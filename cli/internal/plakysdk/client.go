package plakysdk

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math"
	"mime/multipart"
	"net"
	"net/http"
	"net/textproto"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
)

const (
	DefaultServerURL        = "https://api.plaky.com"
	DefaultMaxRetries       = 2
	MaxGETRetries           = 10
	DefaultMaxResponseBytes = int64(16 * 1024 * 1024)
	MaxResponseBytes        = int64(64 * 1024 * 1024)
)

type ClientOptions struct {
	APIKey           string
	ServerURL        string
	Timeout          time.Duration
	UserAgent        string
	HTTPClient       *http.Client
	MaxResponseBytes int64
	MaxRetries       *int
}

type Client struct {
	opts            ClientOptions
	http            *http.Client
	baseURL         *url.URL
	maxRetries      int
	writeHTTP       *http.Client
	preserveNumbers bool
	onWriteDispatch func()
	// redactor removes this client's own API key from every error text a
	// response contributes to.
	redactor Redactor
}

func New(opts ClientOptions) (*Client, error) {
	if strings.TrimSpace(opts.APIKey) == "" {
		return nil, fmt.Errorf("plakysdk: APIKey required")
	}
	if opts.Timeout < 0 {
		return nil, fmt.Errorf("plakysdk: Timeout must be non-negative")
	}
	baseURL, err := ParseServerURL(opts.ServerURL)
	if err != nil {
		return nil, err
	}
	opts.ServerURL = baseURL.String()
	maxRetries := DefaultMaxRetries
	if opts.MaxRetries != nil {
		maxRetries = *opts.MaxRetries
	}
	if maxRetries < 0 || maxRetries > MaxGETRetries {
		return nil, fmt.Errorf("max retries must be between 0 and %d", MaxGETRetries)
	}
	if opts.Timeout == 0 {
		opts.Timeout = 30 * time.Second
	}
	if opts.UserAgent == "" {
		opts.UserAgent = "plaky115-cli"
	}
	if opts.MaxResponseBytes == 0 {
		opts.MaxResponseBytes = DefaultMaxResponseBytes
	}
	if opts.MaxResponseBytes < 0 || opts.MaxResponseBytes > MaxResponseBytes {
		return nil, fmt.Errorf("plakysdk: MaxResponseBytes must be between 1 and %d", MaxResponseBytes)
	}
	hc := opts.HTTPClient
	if hc == nil {
		hc = &http.Client{Timeout: opts.Timeout}
	}
	clone := *hc
	clone.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	writeHTTP := clone
	transport := clone.Transport
	if transport == nil {
		transport = http.DefaultTransport
	}
	if standard, ok := transport.(*http.Transport); ok {
		singleAttempt := standard.Clone()
		singleAttempt.DisableKeepAlives = true
		singleAttempt.Protocols = new(http.Protocols)
		singleAttempt.Protocols.SetHTTP1(true)
		singleAttempt.TLSNextProto = nil
		if singleAttempt.TLSClientConfig != nil {
			singleAttempt.TLSClientConfig.NextProtos = []string{"http/1.1"}
		}
		writeHTTP.Transport = singleAttempt
	}
	return &Client{opts: opts, http: &clone, writeHTTP: &writeHTTP, baseURL: baseURL, maxRetries: maxRetries, redactor: NewRedactor(opts.APIKey)}, nil
}

func ParseServerURL(serverURL string) (*url.URL, error) {
	if serverURL == "" {
		serverURL = DefaultServerURL
	}
	baseURL, err := url.Parse(serverURL)
	if err != nil {
		return nil, fmt.Errorf("plakysdk: invalid ServerURL")
	}
	if (baseURL.Scheme != "http" && baseURL.Scheme != "https") || baseURL.Host == "" || !baseURL.IsAbs() {
		return nil, fmt.Errorf("plakysdk: ServerURL must be an absolute http or https URL")
	}
	if baseURL.Scheme == "http" && !isLoopbackHost(baseURL.Hostname()) {
		return nil, fmt.Errorf("plakysdk: ServerURL must use https except for a literal loopback host")
	}
	if baseURL.User != nil {
		return nil, fmt.Errorf("plakysdk: ServerURL must not include credentials")
	}
	if baseURL.RawQuery != "" || baseURL.ForceQuery || baseURL.Fragment != "" {
		return nil, fmt.Errorf("plakysdk: ServerURL must not include a query or fragment")
	}
	baseURL.Path = strings.TrimRight(baseURL.Path, "/")
	baseURL.RawPath = strings.TrimRight(baseURL.RawPath, "/")
	return baseURL, nil
}

type Request struct {
	SensitiveOutput  bool
	ExpectedStatuses []int
	Method           string
	Path             string
	Query            url.Values
	JSONBody         any
	Multipart        *MultipartFileBody
	Idempotency      string
}

type MultipartFileBody struct {
	FieldName   string
	FileName    string
	ContentType string
	Reader      io.Reader
}

func ValidateResponseShape(operationID, kind string, value any, requiredProperties []string, createdID, sensitiveLink bool) error {
	if err := validateResponseShape(operationID, kind, value, requiredProperties, createdID, sensitiveLink); err != nil {
		return &responseFailure{err}
	}
	return nil
}

func validateResponseShape(operationID, kind string, value any, requiredProperties []string, createdID, sensitiveLink bool) error {
	if kind == "json-array" {
		if _, ok := value.([]any); !ok {
			return fmt.Errorf("%s: response must be an array", operationID)
		}
		return nil
	}
	if kind != "json-object" && kind != "paged-object" {
		return fmt.Errorf("%s: unsupported response kind %q", operationID, kind)
	}
	record, ok := value.(map[string]any)
	if !ok {
		return fmt.Errorf("%s: response must be an object", operationID)
	}
	for _, property := range requiredProperties {
		if _, present := record[property]; !present {
			return fmt.Errorf("%s: response property %q is required", operationID, property)
		}
	}
	if kind == "paged-object" {
		data, dataOK := record["data"].([]any)
		hasMore, hasMoreOK := record["hasMore"].(bool)
		if !dataOK || !hasMoreOK {
			return fmt.Errorf("%s: response must contain array data and boolean hasMore", operationID)
		}
		if len(data) == 0 && hasMore {
			return fmt.Errorf("%s: empty page cannot advertise more results", operationID)
		}
	}
	if createdID && !canonicalResponseInt(record["id"]) {
		return fmt.Errorf("%s: response id must be a canonical non-negative int64", operationID)
	}
	if sensitiveLink {
		rawURL, ok := record["url"].(string)
		link, err := url.Parse(rawURL)
		if !ok || err != nil || link.Scheme != "https" || link.Hostname() == "" {
			return fmt.Errorf("%s: response url must be an absolute HTTPS URL", operationID)
		}
		if expiry, present := record["expiresInSeconds"]; present && !canonicalResponseInt(expiry) {
			return fmt.Errorf("%s: response expiry must be a canonical non-negative int64", operationID)
		}
	}
	return nil
}

// ValidateOptionalArrays checks that each named property of a decoded response
// object is an array when it is present and not null. A failure is a
// response-contract failure, like one from ValidateResponseShape.
func ValidateOptionalArrays(operationID string, value any, properties ...string) error {
	record, _ := value.(map[string]any)
	for _, property := range properties {
		if entry := record[property]; entry != nil {
			if _, ok := entry.([]any); !ok {
				return &responseFailure{fmt.Errorf("%s: %s must be an array", operationID, property)}
			}
		}
	}
	return nil
}

func canonicalResponseInt(value any) bool {
	var raw string
	switch v := value.(type) {
	case string:
		raw = v
	case json.Number:
		raw = v.String()
	case float64:
		if math.Trunc(v) != v || math.Signbit(v) || v >= 1<<53 {
			return false
		}
		raw = strconv.FormatFloat(v, 'f', -1, 64)
	default:
		return false
	}
	_, err := CanonicalInt64ID(raw)
	return err == nil
}

func (c Client) WithExactJSONNumbers() *Client {
	c.preserveNumbers = true
	return &c
}

func (c Client) WithWriteDispatchObserver(observe func()) *Client {
	c.onWriteDispatch = observe
	return &c
}

func (c *Client) Do(ctx context.Context, req Request, out any) error {
	// Before the retry loop, the write-dispatch observer and the masking of a
	// sensitive operation's errors: nothing was sent, and the text names only
	// the request part.
	if err := req.textProblem(); err != nil {
		return err
	}
	err := c.redactor.redactError(c.doWithRetries(ctx, req, out))
	// An error from before the exchange holds nothing the API sent, so it is
	// reported as it is, and not as a failed request.
	if !req.SensitiveOutput || !IsRequestFailure(err) || err == context.Canceled || err == context.DeadlineExceeded {
		return err
	}
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		return &APIError{Status: apiErr.Status, RequestID: maskedRequestID(apiErr.RequestID), Message: downloadFailed}
	}
	var decodeErr *DecodeError
	if errors.As(err, &decodeErr) {
		return &DecodeError{Status: decodeErr.Status, RequestID: maskedRequestID(decodeErr.RequestID), Message: downloadFailed}
	}
	var unexpected *UnexpectedStatusError
	if errors.As(err, &unexpected) {
		return &UnexpectedStatusError{Status: unexpected.Status, RequestID: maskedRequestID(unexpected.RequestID), sensitive: true}
	}
	return &responseFailure{errors.New(downloadFailed)}
}

func (c *Client) doWithRetries(ctx context.Context, req Request, out any) error {
	for attempt := 0; ; attempt++ {
		if err := ctx.Err(); err != nil {
			return err
		}
		err := c.doOnce(ctx, req, out)
		if err == nil || req.Method != http.MethodGet || attempt >= c.maxRetries {
			return err
		}
		delay, retry := retryDelay(err, attempt)
		if !retry {
			return err
		}
		timer := time.NewTimer(delay)
		select {
		case <-ctx.Done():
			timer.Stop()
			return ctx.Err()
		case <-timer.C:
		}
	}
}

func retryDelay(err error, attempt int) (time.Duration, bool) {
	var apiErr *APIError
	if errors.As(err, &apiErr) {
		switch apiErr.Status {
		case 408, 429, 500, 502, 503, 504:
		default:
			return 0, false
		}
		if apiErr.RetryAfterMs != nil {
			return time.Duration(min(*apiErr.RetryAfterMs, 60_000)) * time.Millisecond, true
		}
	} else {
		var failure *transportFailure
		if !errors.As(err, &failure) {
			return 0, false
		}
		var netErr net.Error
		if !(errors.As(err, &netErr) && (netErr.Timeout() || netErr.Temporary())) &&
			!errors.Is(err, io.ErrUnexpectedEOF) && !errors.Is(err, io.EOF) &&
			!errors.Is(err, syscall.ECONNRESET) && !errors.Is(err, syscall.ECONNREFUSED) &&
			!errors.Is(err, syscall.EPIPE) {
			return 0, false
		}
	}
	return (100 * time.Millisecond) << min(attempt, 5), true
}

func (c *Client) doOnce(ctx context.Context, req Request, out any) error {
	u, err := c.requestURL(req.Path)
	if err != nil {
		return operationError(req, "build request URL", err)
	}
	if req.Query != nil {
		u.RawQuery = req.Query.Encode()
	}
	body, contentType, err := prepareRequestBody(ctx, req)
	if err != nil {
		return operationError(req, "prepare request body", err)
	}
	httpReq, err := http.NewRequestWithContext(ctx, req.Method, u.String(), body)
	if err != nil {
		if body != nil {
			_ = body.Close()
		}
		return err
	}
	httpReq.Header.Set("X-API-Key", c.opts.APIKey)
	httpReq.Header.Set("Accept", "application/json")
	if contentType != "" {
		httpReq.Header.Set("Content-Type", contentType)
	}
	if req.Idempotency != "" {
		httpReq.Header.Set("Idempotency-Key", req.Idempotency)
	}
	httpReq.Header.Set("User-Agent", c.opts.UserAgent)
	// The transport refuses such a value without sending anything. Refusing it
	// here keeps that failure from being counted as a dispatched write.
	for name, values := range httpReq.Header {
		if slices.ContainsFunc(values, hasHeaderControl) {
			if body != nil {
				_ = body.Close()
			}
			return fmt.Errorf("request header %s has a control character", name)
		}
	}

	upload, streaming := body.(*multipartRequestBody)
	if streaming {
		stop := context.AfterFunc(ctx, func() { _ = upload.Close() })
		defer stop()
	}
	hc := c.http
	if req.Method != http.MethodGet {
		hc = c.writeHTTP
		if err := ctx.Err(); err != nil {
			if body != nil {
				_ = body.Close()
			}
			return err
		}
		if c.onWriteDispatch != nil {
			c.onWriteDispatch()
		}
	}
	resp, sendErr := hc.Do(httpReq)
	if resp != nil {
		defer resp.Body.Close()
	}
	if body != nil {
		_ = body.Close()
	}
	if sendErr != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return operationError(req, "send request", &transportFailure{sendErr})
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		var raw []byte
		var readErr error
		if !req.SensitiveOutput {
			raw, readErr = readResponseBody(resp.Body, resp.ContentLength, c.opts.MaxResponseBytes)
		}
		apiErr := c.redactor.decodeError(resp.StatusCode, raw, resp.Header)
		if readErr != nil {
			apiErr.Message = "read response body: " + readErr.Error()
			apiErr.cause = readErr
		}
		return apiErr
	}
	if len(req.ExpectedStatuses) != 0 && !slices.Contains(req.ExpectedStatuses, resp.StatusCode) {
		if req.Method == http.MethodGet {
			return &DecodeError{Status: resp.StatusCode, RequestID: c.redactor.SafeErrorText(resp.Header.Get("X-Request-ID")), Message: "decode response: unexpected HTTP status"}
		}
		return &UnexpectedStatusError{Status: resp.StatusCode, RequestID: c.redactor.SafeErrorText(resp.Header.Get("X-Request-ID"))}
	}
	if streaming && !upload.complete.Load() {
		return operationError(req, "write request body", io.ErrUnexpectedEOF)
	}
	raw, err := readResponseBody(resp.Body, resp.ContentLength, c.opts.MaxResponseBytes)
	if err != nil {
		return operationError(req, "read response body", &transportFailure{err})
	}
	if len(raw) == 0 || out == nil {
		return nil
	}
	if err := decodeResponse(raw, out, c.preserveNumbers); err != nil {
		return operationError(req, "decode response body", &responseFailure{err})
	}
	return nil
}

func (c *Client) requestURL(operationPath string) (*url.URL, error) {
	operationURL, err := url.Parse(operationPath)
	if err != nil {
		return nil, err
	}
	if operationURL.IsAbs() || operationURL.Host != "" || operationURL.RawQuery != "" || operationURL.ForceQuery || operationURL.Fragment != "" {
		return nil, fmt.Errorf("operation path must not be an absolute URL, query, or fragment")
	}

	joinedEscapedPath := strings.TrimRight(c.baseURL.EscapedPath(), "/") + "/" + strings.TrimLeft(operationURL.EscapedPath(), "/")
	joinedPath, err := url.PathUnescape(joinedEscapedPath)
	if err != nil {
		return nil, fmt.Errorf("invalid operation path: %w", err)
	}
	target := *c.baseURL
	target.Path = joinedPath
	target.RawPath = ""
	if joinedEscapedPath != joinedPath {
		target.RawPath = joinedEscapedPath
	}
	return &target, nil
}

type transportFailure struct{ error }

func (e *transportFailure) Unwrap() error { return e.error }

func prepareRequestBody(ctx context.Context, req Request) (io.ReadCloser, string, error) {
	if req.JSONBody != nil && req.Multipart != nil {
		return nil, "", fmt.Errorf("JSONBody and Multipart are mutually exclusive")
	}
	if req.JSONBody != nil {
		encoded, err := json.Marshal(req.JSONBody)
		if err != nil {
			return nil, "", err
		}
		return io.NopCloser(bytes.NewReader(encoded)), "application/json", nil
	}
	m := req.Multipart
	if m == nil {
		return nil, "", nil
	}
	if m.Reader == nil {
		return nil, "", fmt.Errorf("multipart reader is required")
	}
	if m.FileName == "" {
		return nil, "", fmt.Errorf("multipart filename is required")
	}

	fieldName := m.FieldName
	if fieldName == "" {
		fieldName = "file"
	}
	contentType := m.ContentType
	if contentType == "" {
		contentType = "application/octet-stream"
	}
	var framing bytes.Buffer
	writer := multipart.NewWriter(&framing)
	header := make(textproto.MIMEHeader)
	// Written by hand in the form fetch sends. mime.FormatMediaType would turn a
	// non-ASCII name into filename*=utf-8''..., which RFC 7578 section 4.2 rules
	// out for multipart/form-data, and would backslash-escape a quote.
	header.Set("Content-Disposition", `form-data; name="`+formDataParameter.Replace(fieldName)+`"; filename="`+formDataParameter.Replace(m.FileName)+`"`)
	header.Set("Content-Type", contentType)
	if _, err := writer.CreatePart(header); err != nil {
		return nil, "", err
	}
	headerBytes := framing.Len()
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	trailer := bytes.NewReader(framing.Bytes()[headerBytes:])
	body := &multipartRequestBody{ctx: ctx, trailer: trailer,
		reader: io.MultiReader(bytes.NewReader(framing.Bytes()[:headerBytes]), m.Reader, trailer)}
	body.closeSource = sync.OnceFunc(func() {
		if source, ok := m.Reader.(io.Closer); ok && !body.complete.Load() {
			_ = source.Close()
		}
	})
	return body, writer.FormDataContentType(), nil
}

// formDataParameter escapes a form-data name or file name as the WHATWG
// multipart/form-data encoding does. Every other character is sent as UTF-8.
var formDataParameter = strings.NewReplacer(`"`, "%22", "\r", "%0D", "\n", "%0A")

type multipartRequestBody struct {
	ctx         context.Context
	reader      io.Reader
	trailer     *bytes.Reader
	closeSource func()
	complete    atomic.Bool
}

func (b *multipartRequestBody) Read(p []byte) (int, error) {
	if err := b.ctx.Err(); err != nil {
		return 0, err
	}
	n, err := b.reader.Read(p)
	if b.trailer.Len() == 0 {
		b.complete.Store(true)
	}
	return n, err
}

func (b *multipartRequestBody) Close() error { b.closeSource(); return nil }

type ResponseTooLargeError struct {
	Limit int64
}

func (e *ResponseTooLargeError) Error() string {
	return fmt.Sprintf("plakysdk: response exceeds the %d-byte buffer limit", e.Limit)
}

func readResponseBody(body io.Reader, contentLength, limit int64) ([]byte, error) {
	if contentLength > limit {
		return nil, &ResponseTooLargeError{Limit: limit}
	}
	raw, err := io.ReadAll(io.LimitReader(body, limit+1))
	if err != nil {
		return nil, err
	}
	if int64(len(raw)) > limit {
		return nil, &ResponseTooLargeError{Limit: limit}
	}
	return raw, nil
}

func isLoopbackHost(host string) bool {
	if strings.EqualFold(host, "localhost") {
		return true
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

func decodeResponse(raw []byte, out any, preserveNumbers bool) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.UseNumber()
	if err := decoder.Decode(out); err != nil {
		return err
	}
	var trailing any
	if err := decoder.Decode(&trailing); err != io.EOF {
		if err == nil {
			return fmt.Errorf("trailing JSON value")
		}
		return fmt.Errorf("trailing JSON: %w", err)
	}
	if !preserveNumbers {
		normalizeSafeJSONNumbers(out)
	}
	return nil
}

func normalizeSafeJSONNumbers(out any) {
	switch target := out.(type) {
	case *any:
		*target = normalizeSafeJSONNumberValue(*target)
	case *map[string]any:
		for key, value := range *target {
			(*target)[key] = normalizeSafeJSONNumberValue(value)
		}
	case *[]any:
		for index, value := range *target {
			(*target)[index] = normalizeSafeJSONNumberValue(value)
		}
	}
}

func normalizeSafeJSONNumberValue(value any) any {
	switch typed := value.(type) {
	case json.Number:
		if typed.String() == "-0" || strings.ContainsAny(typed.String(), ".eE") {
			return typed
		}
		if parsed, err := typed.Int64(); err == nil && parsed > -(1<<53) && parsed < 1<<53 {
			return float64(parsed)
		}
		return typed.String()
	case map[string]any:
		for key, child := range typed {
			typed[key] = normalizeSafeJSONNumberValue(child)
		}
		return typed
	case []any:
		for index, child := range typed {
			typed[index] = normalizeSafeJSONNumberValue(child)
		}
		return typed
	default:
		return value
	}
}

func operationError(req Request, action string, err error) error {
	return fmt.Errorf("%s %s: %s: %w", req.Method, req.Path, action, err)
}

func (c *Client) ServerURL() string { return c.opts.ServerURL }
func (c *Client) APIKey() string    { return c.opts.APIKey }

func CanonicalInt64ID(value string) (string, error) {
	parsed, err := strconv.ParseUint(value, 10, 63)
	if err != nil || strconv.FormatUint(parsed, 10) != value {
		return "", fmt.Errorf("invalid non-negative int64 ID %q", value)
	}
	return value, nil
}
func (c *Client) Timeout() time.Duration {
	return c.http.Timeout
}
func (c *Client) UserAgent() string { return c.opts.UserAgent }
