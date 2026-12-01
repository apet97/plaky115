export function requireApiKey() {
  const apiKey = process.env.PLAKY115_API_KEY ?? process.env.PLAKY115_API_KEY_AUTH;
  if (!apiKey) {
    console.error("Set PLAKY115_API_KEY before running this example.");
    process.exit(1);
  }
  return apiKey;
}

export function clientOptions() {
  const serverURL = process.env.PLAKY115_BASE_URL;
  return { apiKey: requireApiKey(), ...(serverURL ? { serverURL } : {}) };
}

/**
 * @template {string} Name
 * @param {...Name} names
 * @returns {Record<Name, string>}
 */
export function requireIds(...names) {
  const out = /** @type {Record<Name, string>} */ ({});
  for (const name of names) {
    const value = process.env[name];
    if (!value) {
      console.error(`Set ${name} before running this example.`);
      process.exit(1);
    }
    out[name] = value;
  }
  return out;
}
