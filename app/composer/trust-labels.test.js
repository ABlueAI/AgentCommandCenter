'use strict';
// Run: node app/composer/trust-labels.test.js
//
// S92: FIDES's test cases for the label core, ported from microsoft/agent-framework (MIT,
// Copyright (c) Microsoft Corporation) python/packages/core/tests/test_security.py at
// 3ed51591a9646c47822003546e7d618495e74a27 (the record named 9be7ded; at both commits security.py
// is byte-identical and the test file differs only in type-checker comments, so both are pinned at
// 3ed5159: docs/decisions/OSS-injection-defense.md). Each block names its upstream class; each
// label starts with the upstream test's name. Upstream cases that test the framework middleware
// itself (sessions, approval replay, auto-invoke) are not ported, because that code isn't.
// Mako's fail-closed changes (trust-labels.js header) each have a test at the end, marked [Mako].

const t = require('./trust-labels');
const { ContentLabel, IntegrityLabel: I, ConfidentialityLabel: C, combineLabels, checkConfidentialityAllowed,
  ContentVariableStore, VariableReferenceContent, storeUntrustedContent, decide, resultLabel, LabelError } = t;

let passed = 0, failed = 0;
function assert(cond, label) {
  if (cond) { process.stdout.write('  ✓ ' + label + '\n'); passed++; }
  else { process.stderr.write('  x FAIL: ' + label + '\n'); failed++; }
}
function throws(fn, test) {
  try { fn(); } catch (e) { return test ? test(e) : true; }
  return false;
}
const P = t.PRINCIPAL_METADATA_KEY;
const principalMetadata = (userId, tenantId = 'tenant-a') => ({ [P]: [{ tenant_id: tenantId, user_id: userId }] });
const identityDestination = (principals) => ({ max_allowed_confidentiality: C.USER_IDENTITY, ...(principals !== null ? { [P]: principals } : {}) });

process.stdout.write('\nTestContentLabel\n');
{
  const label = new ContentLabel();
  assert(label.integrity === I.TRUSTED && label.confidentiality === C.PUBLIC && label.isTrusted() && label.isPublic(), 'test_create_label_defaults');
  const custom = new ContentLabel({ integrity: I.UNTRUSTED, confidentiality: C.PRIVATE, metadata: { user_id: '123' } });
  assert(custom.integrity === I.UNTRUSTED && custom.confidentiality === C.PRIVATE && !custom.isTrusted() && !custom.isPublic() && custom.metadata.user_id === '123', 'test_create_label_custom');
  const data = new ContentLabel({ integrity: I.UNTRUSTED, confidentiality: C.USER_IDENTITY, metadata: { source: 'external' } }).toDict();
  assert(data.integrity === 'untrusted' && data.confidentiality === 'user_identity' && data.metadata.source === 'external', 'test_label_serialization');
  const back = ContentLabel.fromDict({ integrity: 'trusted', confidentiality: 'private', metadata: { key: 'value' } });
  assert(back.integrity === I.TRUSTED && back.confidentiality === C.PRIVATE && back.metadata.key === 'value', 'test_label_deserialization');
}

process.stdout.write('\nTestCombineLabels\n');
{
  const empty = combineLabels();
  assert(empty.integrity === I.TRUSTED && empty.confidentiality === C.PUBLIC, 'test_combine_empty');
  const single = combineLabels(new ContentLabel({ integrity: I.UNTRUSTED, confidentiality: C.PRIVATE }));
  assert(single.integrity === I.UNTRUSTED && single.confidentiality === C.PRIVATE, 'test_combine_single');
  assert(combineLabels(new ContentLabel({ integrity: I.TRUSTED }), new ContentLabel({ integrity: I.UNTRUSTED }), new ContentLabel({ integrity: I.TRUSTED })).integrity === I.UNTRUSTED,
    'test_combine_most_restrictive_integrity');
  assert(combineLabels(new ContentLabel({ confidentiality: C.PUBLIC }), new ContentLabel({ confidentiality: C.USER_IDENTITY }), new ContentLabel({ confidentiality: C.PRIVATE })).confidentiality === C.USER_IDENTITY,
    'test_combine_most_restrictive_confidentiality');
  const m = combineLabels(new ContentLabel({ metadata: { key1: 'value1' } }), new ContentLabel({ metadata: { key2: 'value2' } }));
  assert(m.metadata.key1 === 'value1' && m.metadata.key2 === 'value2', 'test_combine_metadata_merged');
  const u = combineLabels(new ContentLabel({ confidentiality: C.USER_IDENTITY, metadata: principalMetadata('user-a') }), new ContentLabel({ confidentiality: C.USER_IDENTITY, metadata: principalMetadata('user-b') }));
  assert(JSON.stringify(u.metadata[P]) === JSON.stringify([{ tenant_id: 'tenant-a', user_id: 'user-a' }, { tenant_id: 'tenant-a', user_id: 'user-b' }]),
    'test_combine_user_identity_principals_uses_set_union');
}

process.stdout.write('\nTestContentVariableStore\n');
{
  const store = new ContentVariableStore();
  const id = store.store('test content', new ContentLabel({ integrity: I.UNTRUSTED }));
  const [content, label] = store.retrieve(id);
  assert(id.startsWith('var_') && content === 'test content' && label.integrity === I.UNTRUSTED, 'test_store_and_retrieve');
  const id2 = store.store('test', new ContentLabel());
  assert(store.exists(id2) && !store.exists('nonexistent'), 'test_exists');
  assert(throws(() => new ContentVariableStore().retrieve('nonexistent'), (e) => e.code === 'unknown_variable'), 'test_retrieve_nonexistent_raises');
  const s2 = new ContentVariableStore();
  const a = s2.store('content1', new ContentLabel()); const b = s2.store('content2', new ContentLabel());
  assert(s2.listVariables().includes(a) && s2.listVariables().includes(b) && s2.listVariables().length === 2, 'test_list_variables');
  s2.clear();
  assert(s2.listVariables().length === 0, 'test_clear');
}

process.stdout.write('\nTestVariableReferenceContent\n');
{
  const ref = new VariableReferenceContent('var_abc123', new ContentLabel({ integrity: I.UNTRUSTED }), 'Test content');
  assert(ref.variableId === 'var_abc123' && ref.label.integrity === I.UNTRUSTED && ref.description === 'Test content' && ref.type === 'variable_reference', 'test_create_reference');
  const d = new VariableReferenceContent('var_abc123', new ContentLabel({ integrity: I.UNTRUSTED }), 'Test').toDict();
  assert(d.type === 'variable_reference' && d.variable_id === 'var_abc123' && d.security_label.integrity === 'untrusted' && d.description === 'Test', 'test_reference_serialization');
  const r1 = VariableReferenceContent.fromDict({ type: 'variable_reference', variable_id: 'var_abc123', security_label: { integrity: 'untrusted', confidentiality: 'public' }, description: 'Test' });
  assert(r1.variableId === 'var_abc123' && r1.label.integrity === I.UNTRUSTED && r1.description === 'Test', 'test_reference_deserialization');
  const r2 = VariableReferenceContent.fromDict({ type: 'variable_reference', variable_id: 'var_abc123', label: { integrity: 'untrusted', confidentiality: 'public' }, description: 'Test' });
  assert(r2.variableId === 'var_abc123' && r2.label.integrity === I.UNTRUSTED && r2.description === 'Test', 'test_reference_deserialization_legacy_label_key');
}

process.stdout.write('\nTestStoreUntrustedContent\n');
{
  const store = new ContentVariableStore();
  const ref = storeUntrustedContent(store, 'test content', { label: new ContentLabel({ integrity: I.UNTRUSTED, confidentiality: C.PRIVATE }), description: 'Test' });
  assert(ref.variableId.startsWith('var_') && ref.label.integrity === I.UNTRUSTED && ref.label.confidentiality === C.PRIVATE && ref.description === 'Test', 'test_store_with_label');
  const def = storeUntrustedContent(store, 'test content');
  assert(def.label.integrity === I.UNTRUSTED && def.label.confidentiality === C.PUBLIC, 'test_store_default_label');
}

process.stdout.write('\nTestPolicyEnforcementMiddleware (the decision cases)\n');
{
  // fixture: allow_untrusted_tools={"allowed_function"}, block_on_violation=True
  const base = { allowUntrustedTools: ['allowed_function'] };
  assert(decide({ ...base, tool: 'restricted_function', contextLabel: new ContentLabel({ integrity: I.TRUSTED }) }).decision === 'allow', 'test_trusted_call_allowed');
  const invalid = [
    { source_integrity: 'TRUSTED' }, { source_integrity: null }, { confidentiality: 'PUBLIC' }, { confidentiality: null },
    { max_allowed_confidentiality: 'PUBLIC' }, { max_allowed_confidentiality: null }, { accepts_untrusted: 'true' }, { accepts_untrusted: null },
    { max_allowed_confidentialty: 'public' }, { Max_Allowed_Confidentiality: 'public' },
  ];
  for (const props of invalid) {
    const r = decide({ tool: 'restricted_function', contextLabel: new ContentLabel(), policy: props });
    assert(r.decision === 'block' && r.violations[0].type === 'invalid_policy', `test_invalid_tool_policy_is_blocked[${JSON.stringify(props)}]`);
  }
  assert(decide({ tool: 'restricted_function', contextLabel: new ContentLabel(), policy: { confidentiality_note: 'integration-owned metadata', provider_feature: true } }).decision === 'allow',
    'test_unrelated_tool_metadata_is_allowed');
  const blocked = decide({ ...base, tool: 'restricted_function', contextLabel: new ContentLabel({ integrity: I.UNTRUSTED }) });
  assert(blocked.decision === 'block' && blocked.violations[0].type === 'untrusted_context', 'test_untrusted_call_blocked');
  assert(decide({ ...base, tool: 'allowed_function', contextLabel: new ContentLabel({ integrity: I.UNTRUSTED }) }).decision === 'allow', 'test_untrusted_call_allowed_for_whitelisted_tool');
  const ask = decide({ tool: 'restricted_function', contextLabel: new ContentLabel({ integrity: I.UNTRUSTED }), approvalOnViolation: true });
  assert(ask.decision === 'ask' && ask.violations[0].type === 'untrusted_context', 'test_untrusted_call_requests_policy_approval');
  const conf = decide({ tool: 'restricted_function', contextLabel: new ContentLabel({ confidentiality: C.PRIVATE }), policy: { max_allowed_confidentiality: 'public' }, approvalOnViolation: true });
  assert(conf.decision === 'ask' && conf.violations[0].type === 'max_allowed_confidentiality' && /PRIVATE/.test(conf.violations[0].reason), 'test_confidentiality_violation_requests_policy_approval');
  assert(decide({ tool: 'restricted_function', contextLabel: new ContentLabel({ integrity: I.UNTRUSTED }), approvalOnViolation: true, approved: true }).decision === 'allow',
    'test_policy_approved_replay_executes_tool (the approved call goes on)');
  const both = decide({ tool: 'restricted_function', contextLabel: new ContentLabel({ integrity: I.UNTRUSTED, confidentiality: C.PRIVATE }), policy: { max_allowed_confidentiality: 'public' }, approvalOnViolation: true });
  assert(both.decision === 'ask' && both.violations.map((v) => v.type).join() === 'untrusted_context,max_allowed_confidentiality', 'test_multiple_violations_disclosed_in_single_approval');
  const arg = decide({ tool: 'restricted_function', contextLabel: new ContentLabel(), argumentLabel: new ContentLabel({ integrity: I.UNTRUSTED }) });
  assert(arg.decision === 'block' && arg.violations[0].type === 'untrusted_arguments', 'TestVariableArgumentPolicy: an untrusted value resolved into an argument is blocked');
}

process.stdout.write('\nTestTieredLabelPropagation\n');
{
  // test_argument_label_cannot_promote_default_integrity: a "trusted" label claimed inside an
  // argument never makes a result trusted.
  assert(resultLabel({ claimedLabels: [new ContentLabel({ integrity: I.TRUSTED })] }).integrity === I.UNTRUSTED, 'test_argument_label_cannot_promote_default_integrity');
  // test_argument_integrity_only_restricts_authoritative_fallback: every combination
  let all = true;
  for (const def of [I.TRUSTED, I.UNTRUSTED]) for (const stored of [null, I.TRUSTED, I.UNTRUSTED]) for (const source of [null, I.TRUSTED, I.UNTRUSTED]) for (const claimed of [null, I.TRUSTED, I.UNTRUSTED]) {
    const r = resultLabel({
      defaultIntegrity: def,
      policy: source ? { source_integrity: source } : {},
      storedLabels: stored ? [new ContentLabel({ integrity: stored, confidentiality: C.USER_IDENTITY, metadata: principalMetadata('user-a') })] : [],
      claimedLabels: claimed ? [new ContentLabel({ integrity: claimed, confidentiality: C.PRIVATE, metadata: principalMetadata('unowned-user') })] : [],
    });
    let want = stored || def;
    if (claimed === I.UNTRUSTED) want = I.UNTRUSTED;
    if (source) want = source;
    const wantConf = stored ? C.USER_IDENTITY : claimed ? C.PRIVATE : C.PUBLIC;
    const principalsOk = stored ? JSON.stringify(r.metadata[P]) === JSON.stringify(principalMetadata('user-a')[P]) : !(P in r.metadata);
    if (r.integrity !== want || r.confidentiality !== wantConf || !principalsOk) { all = false; process.stderr.write(`    case def=${def} stored=${stored} source=${source} claimed=${claimed}: ${r}\n`); }
  }
  assert(all, 'test_argument_integrity_only_restricts_authoritative_fallback (all 54 combinations)');
  assert(resultLabel({ policy: { source_integrity: 'trusted' }, claimedLabels: [new ContentLabel({ integrity: I.UNTRUSTED })] }).integrity === I.TRUSTED, 'test_source_integrity_overrides_input_labels');
  for (const c of [C.PRIVATE, C.USER_IDENTITY]) {
    const r = resultLabel({ policy: { source_integrity: 'trusted' }, storedLabels: [new ContentLabel({ integrity: I.UNTRUSTED, confidentiality: c })] });
    assert(r.integrity === I.TRUSTED && r.confidentiality === c, `test_hidden_input_confidentiality_propagates_to_transform_result[${c}]`);
  }
  const dec = resultLabel({ policy: { source_integrity: 'untrusted' }, storedLabels: [new ContentLabel({ integrity: I.UNTRUSTED, confidentiality: C.PRIVATE })], embeddedLabels: [new ContentLabel({ integrity: I.TRUSTED, confidentiality: C.PUBLIC })] });
  assert(dec.integrity === I.UNTRUSTED && dec.confidentiality === C.PRIVATE, 'test_embedded_public_label_cannot_declassify_hidden_input');
  assert(resultLabel({ policy: { source_integrity: 'trusted' }, embeddedLabels: [new ContentLabel({ integrity: I.UNTRUSTED })] }).integrity === I.UNTRUSTED, 'test_embedded_labels_override_source_integrity');
  assert(resultLabel({ claimedLabels: [new ContentLabel({ integrity: I.UNTRUSTED })] }).integrity === I.UNTRUSTED, 'test_no_source_integrity_falls_back_to_input_labels');
  assert(resultLabel({}).integrity === I.UNTRUSTED, 'test_no_labels_anywhere_defaults_untrusted');
}

process.stdout.write('\nTestMaxAllowedConfidentiality\n');
{
  const send = (label, max, extra) => decide({ tool: 'send', contextLabel: label, policy: { max_allowed_confidentiality: max, ...(extra || {}) } });
  assert(send(new ContentLabel({ integrity: I.TRUSTED, confidentiality: C.PUBLIC }), 'public').decision === 'allow', 'test_public_data_allowed_to_public_destination');
  const priv = send(new ContentLabel({ integrity: I.TRUSTED, confidentiality: C.PRIVATE }), 'public');
  assert(priv.decision === 'block' && /exfiltration/i.test(priv.violations[0].reason), 'test_private_data_blocked_from_public_destination');
  assert(send(new ContentLabel({ integrity: I.TRUSTED, confidentiality: C.USER_IDENTITY }), 'private').decision === 'block', 'test_user_identity_data_blocked_from_private_destination');
  assert(send(new ContentLabel({ integrity: I.TRUSTED, confidentiality: C.PRIVATE }), 'private').decision === 'allow', 'test_private_data_allowed_to_private_destination');
  const both = send(new ContentLabel({ integrity: I.UNTRUSTED, confidentiality: C.PRIVATE }), 'public', { accepts_untrusted: false });
  assert(both.decision === 'block' && both.violations.length === 2, 'test_combined_integrity_and_confidentiality_violation');
  assert(decide({ tool: 'identity_destination', contextLabel: new ContentLabel({ confidentiality: C.USER_IDENTITY, metadata: principalMetadata('user-a') }), policy: identityDestination(principalMetadata('user-a')[P]) }).decision === 'allow',
    'test_matching_user_identity_principal_is_allowed');
  const cases = [
    ['different-user', principalMetadata('user-a'), principalMetadata('user-b')[P]],
    ['different-tenant', principalMetadata('user-a', 'tenant-a'), principalMetadata('user-a', 'tenant-b')[P]],
    ['missing-source', {}, principalMetadata('user-a')[P]],
    ['missing-destination', principalMetadata('user-a'), null],
    ['malformed-source', { [P]: { tenant_id: 'tenant-a', user_id: 'user-a' } }, principalMetadata('user-a')[P]],
    ['malformed-destination', principalMetadata('user-a'), { tenant_id: 'tenant-a', user_id: 'user-a' }],
  ];
  for (const [id, src, dest] of cases) {
    const r = decide({ tool: 'identity_destination', contextLabel: new ContentLabel({ confidentiality: C.USER_IDENTITY, metadata: src }), policy: identityDestination(dest) });
    assert(r.decision === 'block' && r.violations[0].type === 'principal_mismatch', `test_user_identity_principal_mismatch_is_blocked[${id}]`);
  }
  const combined = combineLabels(new ContentLabel({ confidentiality: C.USER_IDENTITY, metadata: principalMetadata('user-a') }), new ContentLabel({ confidentiality: C.USER_IDENTITY, metadata: principalMetadata('user-b') }));
  const sub = decide({ tool: 'identity_destination', contextLabel: combined, policy: identityDestination(principalMetadata('user-a')[P]) });
  assert(sub.decision === 'block' && sub.violations[0].type === 'principal_mismatch', 'test_combined_principals_require_destination_subset');
}

process.stdout.write('\nTestCheckConfidentialityAllowed\n');
{
  const L = (c, md) => new ContentLabel({ confidentiality: c, metadata: md });
  assert(checkConfidentialityAllowed(L(C.PUBLIC), C.PUBLIC) === true, 'test_public_to_public_allowed');
  assert(checkConfidentialityAllowed(L(C.PUBLIC), C.PRIVATE) === true, 'test_public_to_private_allowed');
  assert(checkConfidentialityAllowed(L(C.PUBLIC), C.USER_IDENTITY) === true, 'test_public_to_user_identity_allowed');
  assert(checkConfidentialityAllowed(L(C.PRIVATE), C.PUBLIC) === false, 'test_private_to_public_blocked');
  assert(checkConfidentialityAllowed(L(C.PRIVATE), C.PRIVATE) === true, 'test_private_to_private_allowed');
  assert(checkConfidentialityAllowed(L(C.PRIVATE), C.USER_IDENTITY) === true, 'test_private_to_user_identity_allowed');
  assert(checkConfidentialityAllowed(L(C.USER_IDENTITY), C.PUBLIC) === false, 'test_user_identity_to_public_blocked');
  assert(checkConfidentialityAllowed(L(C.USER_IDENTITY), C.PRIVATE) === false, 'test_user_identity_to_private_blocked');
  assert(checkConfidentialityAllowed(L(C.USER_IDENTITY, principalMetadata('user-a')), C.USER_IDENTITY, { authorizedPrincipals: principalMetadata('user-a')[P] }) === true,
    'test_matching_user_identity_to_user_identity_allowed');
  const principal = Object.freeze({ tenant_id: 'tenant-a', user_id: 'user-a' });
  assert(checkConfidentialityAllowed(L(C.USER_IDENTITY, { [P]: [principal] }), C.USER_IDENTITY, { authorizedPrincipals: [principal] }) === true,
    'test_user_identity_accepts_sequence_and_mapping_implementations (frozen objects)');
  for (const [id, src, dest] of [
    ['different-user', principalMetadata('user-a'), principalMetadata('user-b')[P]],
    ['different-tenant', principalMetadata('user-a', 'tenant-a'), principalMetadata('user-a', 'tenant-b')[P]],
    ['missing-source', {}, principalMetadata('user-a')[P]],
    ['missing-destination', principalMetadata('user-a'), undefined],
  ]) {
    assert(checkConfidentialityAllowed(L(C.USER_IDENTITY, src), C.USER_IDENTITY, { authorizedPrincipals: dest }) === false, `test_user_identity_requires_matching_principals[${id}]`);
  }
}

process.stdout.write('\nMako\'s fail-closed changes\n');
{
  assert(ContentLabel.fromDict({}).integrity === I.UNTRUSTED && ContentLabel.fromDict({}).confidentiality === C.PRIVATE, '[Mako] a tag with no integrity or confidentiality reads as untrusted and private');
  assert(ContentLabel.fromDict({ integrity: 'TRUSTED', confidentiality: 'nope' }).integrity === I.UNTRUSTED, '[Mako] an unknown integrity value reads as untrusted, never trusted');
  assert(ContentLabel.fromDict({ integrity: 'trusted', confidentiality: 'nope' }).confidentiality === C.PRIVATE, '[Mako] an unknown confidentiality value reads as private');
  assert(['toString', 'constructor', 'nope'].every((v) => throws(() => checkConfidentialityAllowed(new ContentLabel(), v), (e) => e instanceof LabelError)),
    '[Mako] a limit outside the closed list (a prototype name included) is a LabelError, never an allow');
  assert(throws(() => combineLabels(new ContentLabel(), { integrity: 'trusted' }), (e) => e instanceof LabelError), '[Mako] combining something that is not a label is a LabelError');
  assert(ContentLabel.fromDict(null).integrity === I.UNTRUSTED && ContentLabel.fromDict('trusted').integrity === I.UNTRUSTED, '[Mako] a tag that is not an object reads as untrusted');
  assert(VariableReferenceContent.fromDict({ variable_id: 'var_x' }).label.integrity === I.UNTRUSTED, '[Mako] a variable reference with no label is untrusted');
  assert(t.labelOf('plain text').integrity === I.UNTRUSTED && t.labelOf({ text: 'x' }).integrity === I.UNTRUSTED, '[Mako] a value with no tag is untrusted');
  assert(t.labelOf({ security_label: { integrity: 'trusted', confidentiality: 'public' } }).integrity === I.TRUSTED, '[Mako] a value tagged trusted reads as trusted');
  assert(throws(() => new ContentLabel({ integrity: 'mostly' }), (e) => e instanceof LabelError && e.code === 'trust_label_error' && /mostly/.test(e.message)),
    '[Mako] making a label outside the closed list is a LabelError that names the value');
  assert(throws(() => decide({ tool: 'x', contextLabel: { integrity: 'trusted' } }), (e) => e instanceof LabelError), '[Mako] a decision with a context that is not a label is a LabelError, never an allow');
  assert(throws(() => storeUntrustedContent(null, 'x'), (e) => e instanceof LabelError), '[Mako] storing untrusted content needs a store (no global default)');
  const ids = new Set();
  const store = new ContentVariableStore();
  for (let i = 0; i < 200; i++) ids.add(store.store('x', new ContentLabel()));
  assert(ids.size === 200 && [...ids].every((id) => t.VAR_ID_RE.test(id)), '[Mako] variable ids are var_ and 16 random hex digits');
}

process.stdout.write(`\ntrust-labels: ${passed} passed, ${failed} failed\n`);
if (failed) process.exit(1);
