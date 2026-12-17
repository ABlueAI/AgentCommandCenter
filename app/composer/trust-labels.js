'use strict';

// S92: trusted and untrusted data tags, a port of FIDES's label core (D-125, D-126; record:
// docs/decisions/OSS-injection-defense.md, "Verdicts").
//
// Ported from microsoft/agent-framework (MIT, Copyright (c) Microsoft Corporation; text in
// LICENSES/MIT-agent-framework.txt), python/packages/core/agent_framework/security.py at
// 3ed51591a9646c47822003546e7d618495e74a27, to JavaScript. Taken: IntegrityLabel,
// ConfidentialityLabel, ContentLabel, combine_labels, check_confidentiality_allowed,
// ContentVariableStore, VariableReferenceContent, store_untrusted_content, the principal-set
// checks they need (_canonical_principals), the tool-policy parse (_parse_tool_security_policy),
// the block, ask or allow decision of PolicyEnforcementFunctionMiddleware (_process_in_scope and
// _check_confidentiality_policy_detailed) and the tiered result label of
// LabelTrackingFunctionMiddleware (_extract_content_label's restrict-only rule and the tier
// fallback). Not taken: the middleware classes, sessions, approval replay, the MCP proxy and the
// quarantined-LLM client; the Python framework never runs. The tests are ported in
// trust-labels.test.js from python/packages/core/tests/test_security.py at the same commit.
//
// What Mako changed, each one fail-closed (PLAN-1.1.md "S51 details", S92: "a value with no tag
// or an unknown tag is treated as untrusted, and a tagging error stops the call with a named
// reason, never passes it as trusted"):
//   - ContentLabel.fromDict and VariableReferenceContent.fromDict read a missing or unknown
//     integrity as untrusted (upstream defaults a missing one to trusted, and raises on an
//     unknown one) and a missing or unknown confidentiality as private (upstream: public).
//   - labelOf(value) reads the tag a value carries; no tag is untrusted.
//   - The constructor still refuses a value outside the closed lists, as upstream does, but with
//     a LabelError that names it, so a caller can stop the call with that reason.
//   - The variable store makes its ids from crypto random bytes and takes no global default:
//     storeUntrustedContent needs the store to write to.
//   - Error text is cut with Mako's shared sliceWhole, so a cut never splits a character (#648).

const crypto = require('crypto');
const { sliceWhole } = require('../slice-whole');

const IntegrityLabel = Object.freeze({ TRUSTED: 'trusted', UNTRUSTED: 'untrusted' });
const ConfidentialityLabel = Object.freeze({ PUBLIC: 'public', PRIVATE: 'private', USER_IDENTITY: 'user_identity' });
const INTEGRITY_VALUES = Object.values(IntegrityLabel);
const CONFIDENTIALITY_VALUES = Object.values(ConfidentialityLabel);
const CONF_RANK = { public: 0, private: 1, user_identity: 2 };
const PRINCIPAL_METADATA_KEY = 'principals';

// A tag that can't be read or made. Its message names what was wrong; the dispatch core turns it
// into the trust_label_error refusal.
class LabelError extends Error {
  constructor(message) {
    super(sliceWhole(message, 300));
    this.name = 'LabelError';
    this.code = 'trust_label_error';
  }
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// _canonical_principals: a non-empty list of { tenant_id, user_id }, both non-empty strings and
// nothing else; sorted and without repeats.
function canonicalPrincipals(value, source) {
  if (!Array.isArray(value) || value.length === 0) throw new LabelError(`${source} principals must be a non-empty sequence`);
  const seen = new Map();
  for (const item of value) {
    if (!isPlainObject(item)) throw new LabelError(`${source} principals must contain mappings`);
    const keys = Object.keys(item).sort();
    if (keys.length !== 2 || keys[0] !== 'tenant_id' || keys[1] !== 'user_id') throw new LabelError(`${source} principal fields must be tenant_id and user_id`);
    const { tenant_id: t, user_id: u } = item;
    if (typeof t !== 'string' || !t.trim() || typeof u !== 'string' || !u.trim()) throw new LabelError(`${source} principal identifiers must be non-empty strings`);
    seen.set(JSON.stringify([t, u]), { tenant_id: t, user_id: u });
  }
  return [...seen.values()].sort((a, b) => (a.tenant_id < b.tenant_id ? -1 : a.tenant_id > b.tenant_id ? 1 : a.user_id < b.user_id ? -1 : a.user_id > b.user_id ? 1 : 0));
}
const principalKey = (p) => JSON.stringify([p.tenant_id, p.user_id]);

class ContentLabel {
  constructor(opts) {
    const o = opts || {};
    const integrity = o.integrity === undefined ? IntegrityLabel.TRUSTED : o.integrity;
    const confidentiality = o.confidentiality === undefined ? ConfidentialityLabel.PUBLIC : o.confidentiality;
    if (!INTEGRITY_VALUES.includes(integrity)) throw new LabelError(`unknown integrity label ${JSON.stringify(integrity)}`);
    if (!CONFIDENTIALITY_VALUES.includes(confidentiality)) throw new LabelError(`unknown confidentiality label ${JSON.stringify(confidentiality)}`);
    this.integrity = integrity;
    this.confidentiality = confidentiality;
    this.metadata = isPlainObject(o.metadata) ? { ...o.metadata } : {};
  }
  isTrusted() { return this.integrity === IntegrityLabel.TRUSTED; }
  isPublic() { return this.confidentiality === ConfidentialityLabel.PUBLIC; }
  toString() { return `ContentLabel(integrity=${this.integrity}, confidentiality=${this.confidentiality})`; }
  toDict() {
    const out = { integrity: this.integrity, confidentiality: this.confidentiality };
    if (Object.keys(this.metadata).length) out.metadata = this.metadata;
    return out;
  }
  // Mako: fail closed. A missing or unknown integrity reads as untrusted, a missing or unknown
  // confidentiality as private (never as trusted or public, upstream's defaults).
  static fromDict(data) {
    const d = isPlainObject(data) ? data : {};
    return new ContentLabel({
      integrity: INTEGRITY_VALUES.includes(d.integrity) ? d.integrity : IntegrityLabel.UNTRUSTED,
      confidentiality: CONFIDENTIALITY_VALUES.includes(d.confidentiality) ? d.confidentiality : ConfidentialityLabel.PRIVATE,
      metadata: isPlainObject(d.metadata) ? d.metadata : undefined,
    });
  }
}

const untrusted = (metadata) => new ContentLabel({ integrity: IntegrityLabel.UNTRUSTED, metadata });
const trusted = (metadata) => new ContentLabel({ integrity: IntegrityLabel.TRUSTED, metadata });

// combine_labels: untrusted if any is; the most restrictive confidentiality; non-principal
// metadata merged; for USER_IDENTITY, the union of the principal sets (dropped if any is invalid).
function combineLabels(...labels) {
  if (!labels.length) return new ContentLabel();
  for (const l of labels) if (!(l instanceof ContentLabel)) throw new LabelError('combineLabels takes ContentLabel values only');
  const integrity = labels.some((l) => l.integrity === IntegrityLabel.UNTRUSTED) ? IntegrityLabel.UNTRUSTED : IntegrityLabel.TRUSTED;
  const confidentiality = labels.reduce((m, l) => (CONF_RANK[l.confidentiality] > CONF_RANK[m] ? l.confidentiality : m), ConfidentialityLabel.PUBLIC);
  const merged = {};
  for (const l of labels) for (const [k, v] of Object.entries(l.metadata)) if (k !== PRINCIPAL_METADATA_KEY) merged[k] = v;
  if (confidentiality === ConfidentialityLabel.USER_IDENTITY) {
    const sets = [];
    let valid = true;
    for (const l of labels) {
      if (l.confidentiality !== ConfidentialityLabel.USER_IDENTITY) continue;
      try { sets.push(canonicalPrincipals(l.metadata[PRINCIPAL_METADATA_KEY], 'USER_IDENTITY label')); } catch (e) { if (!(e instanceof LabelError)) throw e; valid = false; break; }
    }
    if (valid && sets.length) {
      const all = new Map();
      for (const s of sets) for (const p of s) all.set(principalKey(p), p);
      merged[PRINCIPAL_METADATA_KEY] = canonicalPrincipals([...all.values()], 'combined');
    }
  }
  return new ContentLabel({ integrity, confidentiality, metadata: Object.keys(merged).length ? merged : undefined });
}

// check_confidentiality_allowed: may data under contextLabel go to a destination that accepts at
// most maxAllowed? USER_IDENTITY also needs the source's principals inside the destination's.
function checkConfidentialityAllowed(contextLabel, maxAllowed, opts) {
  if (!(contextLabel instanceof ContentLabel)) throw new LabelError('checkConfidentialityAllowed needs a ContentLabel');
  if (!CONFIDENTIALITY_VALUES.includes(maxAllowed)) throw new LabelError(`unknown confidentiality label ${JSON.stringify(maxAllowed)}`);
  if (CONF_RANK[contextLabel.confidentiality] > CONF_RANK[maxAllowed]) return false;
  if (contextLabel.confidentiality !== ConfidentialityLabel.USER_IDENTITY) return true;
  let source; let dest;
  try {
    source = canonicalPrincipals(contextLabel.metadata[PRINCIPAL_METADATA_KEY], 'source label');
    dest = new Set(canonicalPrincipals(opts && opts.authorizedPrincipals, 'destination').map(principalKey));
  } catch (e) { if (!(e instanceof LabelError)) throw e; return false; }
  return source.every((p) => dest.has(principalKey(p)));
}

// ContentVariableStore: untrusted content kept out of the model's context behind an id.
const VAR_ID_RE = /^var_[0-9a-f]{16}$/;
class ContentVariableStore {
  constructor(opts) {
    this._storage = new Map();
    this._randomBytes = (opts && opts.randomBytes) || crypto.randomBytes;
  }
  store(content, label) {
    if (!(label instanceof ContentLabel)) throw new LabelError('stored content needs a ContentLabel');
    let id;
    do { id = `var_${this._randomBytes(8).toString('hex')}`; } while (this._storage.has(id));
    this._storage.set(id, { content, label });
    return id;
  }
  retrieve(varId) {
    if (!this._storage.has(varId)) {
      const e = new Error(`Variable ${sliceWhole(varId, 40)} not found in store`);
      e.code = 'unknown_variable';
      throw e;
    }
    const { content, label } = this._storage.get(varId);
    return [content, label];
  }
  exists(varId) { return this._storage.has(varId); }
  clear() { this._storage.clear(); }
  listVariables() { return [...this._storage.keys()]; }
}

class VariableReferenceContent {
  constructor(variableId, label, description) {
    if (!(label instanceof ContentLabel)) throw new LabelError('a variable reference needs a ContentLabel');
    this.variableId = variableId;
    this.label = label;
    this.description = description === undefined ? null : description;
    this.type = 'variable_reference';
  }
  toString() { return `VariableReferenceContent(variable_id='${this.variableId}'${this.description ? `, description='${this.description}'` : ''})`; }
  toDict(opts) {
    const o = opts || {};
    let out = { type: this.type, variable_id: this.variableId, security_label: this.label.toDict() };
    if (o.exclude) out = Object.fromEntries(Object.entries(out).filter(([k]) => !o.exclude.includes(k)));
    if (this.description) out.description = this.description;
    else if (o.excludeNone === false) out.description = null;
    return out;
  }
  // Accepts "security_label" (preferred) or the legacy "label" key. Mako: a missing label is
  // untrusted (ContentLabel.fromDict).
  static fromDict(data) {
    if (!isPlainObject(data) || typeof data.variable_id !== 'string') throw new LabelError('a variable reference needs a variable_id');
    const labelData = data.security_label || data.label;
    return new VariableReferenceContent(data.variable_id, ContentLabel.fromDict(isPlainObject(labelData) ? labelData : {}), data.description);
  }
}

// store_untrusted_content: store content and return a reference to put in the model's context
// instead. The default label is untrusted and public, as upstream.
function storeUntrustedContent(store, content, opts) {
  if (!(store instanceof ContentVariableStore)) throw new LabelError('storeUntrustedContent needs the variable store to write to');
  const o = opts || {};
  const label = o.label === undefined ? new ContentLabel({ integrity: IntegrityLabel.UNTRUSTED, confidentiality: ConfidentialityLabel.PUBLIC }) : o.label;
  const id = store.store(content, label);
  return new VariableReferenceContent(id, label, o.description);
}

// labelOf(value) (Mako's): the tag a value carries. A ContentLabel is itself; a value with a
// `label` that is one, or a plain-object tag, is read fail-closed; anything without a tag is
// untrusted. Never trusted by default.
function labelOf(value) {
  if (value instanceof ContentLabel) return value;
  if (value instanceof VariableReferenceContent) return value.label;
  if (isPlainObject(value) && value.label instanceof ContentLabel) return value.label;
  if (isPlainObject(value) && isPlainObject(value.security_label)) return ContentLabel.fromDict(value.security_label);
  return untrusted({ source: 'untagged' });
}

// _parse_tool_security_policy: a tool's FIDES policy, without silently accepting unknown values.
const POLICY_KEYS = ['source_integrity', 'confidentiality', 'max_allowed_confidentiality', 'accepts_untrusted', PRINCIPAL_METADATA_KEY];
function parseToolPolicy(props) {
  const p = isPlainObject(props) ? props : {};
  const errors = [];
  for (const k of Object.keys(p)) {
    if (POLICY_KEYS.includes(k)) continue;
    // upstream flags a near-miss of a policy key (difflib, cutoff 0.9); Mako flags a key that
    // differs from one only by case, "-" for "_", or one letter
    const near = POLICY_KEYS.find((pk) => pk === k.toLowerCase().replace(/-/g, '_') || editDistanceOne(pk, k.toLowerCase()));
    if (near) errors.push(`unknown FIDES policy key '${k}'; did you mean '${near}'?`);
  }
  const parseEnum = (key, values) => {
    if (!(key in p)) return null;
    if (typeof p[key] !== 'string') { errors.push(`${key} must be a string`); return null; }
    if (!values.includes(p[key])) { errors.push(`${key} has unknown value '${p[key]}'`); return null; }
    return p[key];
  };
  const sourceIntegrity = parseEnum('source_integrity', INTEGRITY_VALUES);
  const confidentiality = parseEnum('confidentiality', CONFIDENTIALITY_VALUES) || ConfidentialityLabel.PUBLIC;
  const maxAllowedConfidentiality = parseEnum('max_allowed_confidentiality', CONFIDENTIALITY_VALUES);
  let acceptsUntrusted = false;
  if ('accepts_untrusted' in p) {
    if (typeof p.accepts_untrusted === 'boolean') acceptsUntrusted = p.accepts_untrusted;
    else errors.push('accepts_untrusted must be a boolean');
  }
  let principalState = 'absent';
  let principals = null;
  if (PRINCIPAL_METADATA_KEY in p) {
    // upstream records an invalid set as principal_state "invalid" without an error entry; the
    // decision then refuses it as principal_mismatch
    try { principals = canonicalPrincipals(p[PRINCIPAL_METADATA_KEY], 'tool'); principalState = 'valid'; } catch (e) { if (!(e instanceof LabelError)) throw e; principalState = 'invalid'; }
  }
  return { sourceIntegrity, confidentiality, maxAllowedConfidentiality, acceptsUntrusted, principalState, principals, errors };
}
function editDistanceOne(a, b) {
  if (a === b || Math.abs(a.length - b.length) > 1) return false;
  let i = 0; let j = 0; let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

// _check_confidentiality_policy_detailed.
function confidentialityCheck(policy, label) {
  if (policy.errors.length) return { passed: false, failureType: 'invalid_policy', reason: policy.errors.join('; ') };
  const max = policy.maxAllowedConfidentiality;
  if (max !== null && CONF_RANK[label.confidentiality] > CONF_RANK[max]) {
    return { passed: false, failureType: 'max_allowed_confidentiality', reason: `Cannot write ${label.confidentiality.toUpperCase()} data to ${max.toUpperCase()} destination (data exfiltration blocked)` };
  }
  if (label.confidentiality === ConfidentialityLabel.USER_IDENTITY) {
    let source;
    try { source = canonicalPrincipals(label.metadata[PRINCIPAL_METADATA_KEY], 'source label'); } catch (e) {
      if (!(e instanceof LabelError)) throw e;
      return { passed: false, failureType: 'principal_mismatch', reason: 'USER_IDENTITY source or destination principals are missing or invalid' };
    }
    if (max !== ConfidentialityLabel.USER_IDENTITY || policy.principalState !== 'valid') {
      return { passed: false, failureType: 'principal_mismatch', reason: 'USER_IDENTITY destination does not declare an authorized principal set' };
    }
    const dest = new Set(policy.principals.map(principalKey));
    if (!source.every((pr) => dest.has(principalKey(pr)))) {
      return { passed: false, failureType: 'principal_mismatch', reason: 'USER_IDENTITY source principals are not authorized for the destination' };
    }
  }
  return { passed: true, failureType: null, reason: null };
}

// The block, ask or allow decision of PolicyEnforcementFunctionMiddleware, for one tool call.
//   tool                 the tool's name
//   contextLabel         the label of everything in the caller's context so far
//   argumentLabel        the label of the values the call's arguments resolve to (default trusted)
//   policy               the tool's raw FIDES policy (parseToolPolicy's input)
//   allowUntrustedTools  tool names allowed in an untrusted context (upstream's allow-list)
//   approvalOnViolation  ask Blue instead of blocking (upstream's approval_on_violation)
//   approved             Blue approved this very call since the violation arose
// Returns { decision: 'allow' | 'ask' | 'block', violations: [{ type, reason }], effectiveLabel }.
// A policy that doesn't parse is always 'block' (upstream raises before any approval).
function decide(input) {
  const i = input || {};
  if (!(i.contextLabel instanceof ContentLabel)) throw new LabelError('decide needs the context label');
  const argumentLabel = i.argumentLabel === undefined ? new ContentLabel() : i.argumentLabel;
  if (!(argumentLabel instanceof ContentLabel)) throw new LabelError('decide: the argument label is not a ContentLabel');
  const policy = parseToolPolicy(i.policy);
  const effectiveLabel = combineLabels(i.contextLabel, argumentLabel);
  if (policy.errors.length) return { decision: 'block', violations: [{ type: 'invalid_policy', reason: policy.errors.join('; ') }], effectiveLabel };
  const accepts = (i.allowUntrustedTools || []).includes(i.tool) || policy.acceptsUntrusted;
  const violations = [];
  if (i.contextLabel.integrity === IntegrityLabel.UNTRUSTED && !accepts) {
    violations.push({ type: 'untrusted_context', reason: `Tool '${i.tool}' is being called in an UNTRUSTED context` });
  }
  if (argumentLabel.integrity === IntegrityLabel.UNTRUSTED && !accepts) {
    violations.push({ type: 'untrusted_arguments', reason: `Tool '${i.tool}' would receive UNTRUSTED content` });
  }
  const conf = confidentialityCheck(policy, effectiveLabel);
  if (!conf.passed) violations.push({ type: conf.failureType, reason: conf.reason });
  if (!violations.length) return { decision: 'allow', violations, effectiveLabel };
  if (i.approvalOnViolation === true) return { decision: i.approved === true ? 'allow' : 'ask', violations, effectiveLabel };
  return { decision: 'block', violations, effectiveLabel };
}

// The tiered label of a tool's result (LabelTrackingFunctionMiddleware):
//   tier 1  labels embedded in the result restrict the fallback (combined with it); only an
//           authoritative label, one Mako's own code stamped, replaces it
//   tier 2  the tool's declared source_integrity sets the fallback's integrity
//   tier 3  otherwise the labels of stored values the arguments resolved to, or the default
//           integrity (untrusted unless given), restricted by any label an argument claims
// Confidentiality is the most restrictive of the stored and claimed labels; principals come only
// from stored (owned) values, never from a label an argument merely claims.
//   { policy, storedLabels, claimedLabels, embeddedLabels, authoritativeLabel, defaultIntegrity }
function resultLabel(input) {
  const i = input || {};
  const policy = parseToolPolicy(i.policy);
  const stored = i.storedLabels || [];
  const claimed = (i.claimedLabels || []).map((l) => new ContentLabel({ integrity: l.integrity, confidentiality: l.confidentiality,
    metadata: Object.fromEntries(Object.entries(l.metadata).filter(([k]) => k !== PRINCIPAL_METADATA_KEY)) }));
  const defaultIntegrity = i.defaultIntegrity === undefined ? IntegrityLabel.UNTRUSTED : i.defaultIntegrity;
  let integrity = stored.length ? combineLabels(...stored).integrity : defaultIntegrity;
  if (claimed.some((l) => l.integrity === IntegrityLabel.UNTRUSTED)) integrity = IntegrityLabel.UNTRUSTED;
  if (policy.sourceIntegrity !== null) integrity = policy.sourceIntegrity;
  const confSource = [...stored, ...claimed];
  const conf = confSource.length ? combineLabels(...confSource) : new ContentLabel();
  const metadata = {};
  if (stored.length && conf.confidentiality === ConfidentialityLabel.USER_IDENTITY) {
    const ownPrincipals = combineLabels(...stored).metadata[PRINCIPAL_METADATA_KEY];
    if (ownPrincipals) metadata[PRINCIPAL_METADATA_KEY] = ownPrincipals;
  }
  const fallback = new ContentLabel({ integrity, confidentiality: conf.confidentiality, metadata });
  if (i.authoritativeLabel instanceof ContentLabel) return i.authoritativeLabel;
  const embedded = i.embeddedLabels || [];
  if (!embedded.length) return fallback;
  // An embedded label can only restrict: combined with the fallback, and never adds principals the
  // fallback didn't own.
  const combined = combineLabels(fallback, ...embedded);
  if (combined.confidentiality === ConfidentialityLabel.USER_IDENTITY) {
    if (fallback.confidentiality === ConfidentialityLabel.USER_IDENTITY && fallback.metadata[PRINCIPAL_METADATA_KEY]) combined.metadata[PRINCIPAL_METADATA_KEY] = fallback.metadata[PRINCIPAL_METADATA_KEY];
    else delete combined.metadata[PRINCIPAL_METADATA_KEY];
  }
  return combined;
}

module.exports = {
  IntegrityLabel,
  ConfidentialityLabel,
  PRINCIPAL_METADATA_KEY,
  LabelError,
  ContentLabel,
  combineLabels,
  checkConfidentialityAllowed,
  ContentVariableStore,
  VariableReferenceContent,
  storeUntrustedContent,
  VAR_ID_RE,
  labelOf,
  trusted,
  untrusted,
  parseToolPolicy,
  decide,
  resultLabel,
  canonicalPrincipals,
};
