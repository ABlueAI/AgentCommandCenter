// Turns a content security policy block into a Logs-tab line (issue #269). Without it, a voice
// model download that redirects to a host index.html's policy doesn't list fails only as a
// generic "Failed to fetch", indistinguishable from being offline. Logs the origin only (never
// the full URL, which may carry a signed query) and each directive-and-origin pair once.
(function exposeCspViolationLog(global) {
  function clean(value, max) {
    return String(value || '').replace(/[\x00-\x1F\x7F]+/g, ' ').trim().slice(0, max);
  }

  function blockedOrigin(blockedURI) {
    const text = clean(blockedURI, 2048);
    if (!text) return 'unknown';
    try {
      const url = new URL(text);
      return url.origin && url.origin !== 'null' ? url.origin : `${url.protocol}`;
    } catch {
      // 'inline', 'eval', 'self' and similar keywords are not URLs.
      return clean(text, 40);
    }
  }

  function formatCspViolation(event) {
    const directive = clean(event && (event.effectiveDirective || event.violatedDirective), 60) || 'unknown-directive';
    const origin = blockedOrigin(event && event.blockedURI);
    const hint = directive.startsWith('connect-src') || directive.startsWith('script-src')
      ? ' (if this is a voice-model host, add it to the policy in renderer/index.html)'
      : '';
    return { key: `${directive} ${origin}`, line: `[csp] blocked ${directive} to ${origin}${hint}\n` };
  }

  function createCspViolationReporter(log) {
    if (typeof log !== 'function') throw new Error('createCspViolationReporter needs a log function');
    const seen = new Set();
    return function report(event) {
      const { key, line } = formatCspViolation(event);
      if (seen.has(key)) return false;
      seen.add(key);
      log(line);
      return true;
    };
  }

  const api = { formatCspViolation, createCspViolationReporter };
  global.ccCspViolationLog = api;
  if (typeof module === 'object' && module.exports) module.exports = api;
})(typeof window === 'undefined' ? globalThis : window);
