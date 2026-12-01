package plakysdk

const (
	EffectRead        = "read"
	EffectWrite       = "write"
	EffectDestructive = "destructive"
)

type Operation struct {
	Method string `json:"method"`
	Path   string `json:"path"`
	Effect string `json:"effect"`
}
