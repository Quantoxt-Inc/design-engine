import assert from 'node:assert/strict';

// Subset match: every expected key must exist and match in actual (recursively).
// Arrays match exactly (order matters, fixtures are deterministic). Extra
// actual keys are fine. Expected files hold hand-written known values,
// not blessed extractor output.
export function assertSubset(actual, exp, path = '$') {
  if (Array.isArray(exp)) {
    assert.ok(Array.isArray(actual), `${path}: expected array, got ${typeof actual}`);
    assert.equal(actual.length, exp.length, `${path}: array length ${actual.length} !== ${exp.length}`);
    exp.forEach((e, i) => assertSubset(actual[i], e, `${path}[${i}]`));
    return;
  }
  if (exp !== null && typeof exp === 'object') {
    assert.ok(actual !== null && typeof actual === 'object', `${path}: expected object, got ${actual === null ? 'null' : typeof actual}`);
    for (const k of Object.keys(exp)) {
      assert.ok(Object.hasOwn(actual, k), `${path}: missing key ${k}`);
      assertSubset(actual[k], exp[k], `${path}.${k}`);
    }
    return;
  }
  assert.deepEqual(actual, exp, path);
}
