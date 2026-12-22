import { config } from './config.js';

const LEVELS = ['debug', 'info', 'warn', 'error'];

/** Hides the API key and any connect URL (which embeds a credential) in text to be shown. */
export function redactSecrets(text, apiKey = config.apiKey) {
  const out = String(text).replace(/wss?:\/\/[^\s"'<>]+/gi, '[connect URL hidden]');
  return apiKey ? out.replaceAll(apiKey, '[API key hidden]') : out;
}

/**
 * Step-by-step log: "12:30:05 INFO  [session] message".
 * Every line goes through redactSecrets. LOG_LEVEL in .env sets the least
 * important level that is shown.
 */
export function createLogger(scope, { level = config.logLevel, write = console.log, apiKey } = {}) {
  const line = (name) => (message) => {
    if (LEVELS.indexOf(name) < LEVELS.indexOf(level)) return;
    const time = new Date().toTimeString().slice(0, 8);
    write(`${time} ${name.toUpperCase().padEnd(5)} [${scope}] ${redactSecrets(message, apiKey)}`);
  };
  return Object.fromEntries(LEVELS.map((name) => [name, line(name)]));
}
