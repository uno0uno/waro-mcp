import test from "node:test";
import assert from "node:assert/strict";
import {
  validateDate,
  validateEnum,
  validateFields,
  validateSafeString,
  validateUuid,
} from "../build/validate.js";

const UUID = "123e4567-e89b-12d3-a456-426614174000";

test("validateFields accepts contract fields and rejects unknown/bogus fields", () => {
  const allowed = ["id", "status", "totalAmount"];
  assert.doesNotThrow(() => validateFields(allowed, "id,status"));
  assert.doesNotThrow(() => validateFields(allowed, " id , totalAmount "));
  assert.doesNotThrow(() => validateFields(allowed, undefined));
  assert.throws(() => validateFields(allowed, "id,bogus"), /unknown field 'bogus'.*Available: id, status, totalAmount/);
});

test("validateDate accepts YYYY-MM-DD and rejects malformed dates", () => {
  assert.doesNotThrow(() => validateDate("date-from", "2026-03-01"));
  assert.throws(() => validateDate("date-from", "2026-3-1"), /YYYY-MM-DD/);
  assert.throws(() => validateDate("date-from", "2026-13-01"), /YYYY-MM-DD/);
  assert.throws(() => validateDate("date-from", "03/01/2026"), /YYYY-MM-DD/);
});

test("validateUuid accepts UUID and rejects invalid values", () => {
  assert.doesNotThrow(() => validateUuid("profile-id", UUID));
  assert.throws(() => validateUuid("profile-id", "not-a-uuid"), /expected UUID format/);
  assert.throws(() => validateUuid("profile-id", "123e4567-e89b-12d3-a456-42661417400g"), /expected UUID format/);
});

test("validateEnum accepts valid options and rejects invalid values", () => {
  assert.doesNotThrow(() => validateEnum("group-by", "month", ["date", "weekday", "month"]));
  assert.throws(() => validateEnum("group-by", "year", ["date", "weekday", "month"]), /'year' is not allowed/);
});

test("validateSafeString rejects traversal, newlines and query injection", () => {
  assert.doesNotThrow(() => validateSafeString("x", "safe-value"));
  assert.throws(() => validateSafeString("x", "../etc/passwd"), /path traversal/);
  assert.throws(() => validateSafeString("x", "a\nb"), /newline/);
  assert.throws(() => validateSafeString("x", "a?b=1"), /query parameters/);
});
