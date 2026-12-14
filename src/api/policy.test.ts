import { describe, expect, it } from "vitest";
import { diffRoles, isActive, parseExpiry, sameList, syncGuard, toDbTime } from "./policy";

const now = new Date("2026-12-15T10:00:00Z");

describe("toDbTime", () => {
  it("matches SQLite current_timestamp format", () => {
    expect(toDbTime(now)).toBe("2026-12-15 10:00:00");
  });
});

describe("parseExpiry", () => {
  it("treats empty values as no end date", () => {
    for (const v of [null, undefined, ""]) expect(parseExpiry(v, now)).toBeNull();
  });
  it("reads a bare date as the end of that day UTC", () => {
    expect(parseExpiry("2027-01-31", now)).toBe("2027-01-31 23:59:59");
  });
  it("normalises ISO date-times to UTC", () => {
    expect(parseExpiry("2027-01-31T23:59:59+07:00", now)).toBe("2027-01-31 16:59:59");
  });
  it("rejects past, invalid, far-future and non-string values", () => {
    expect(() => parseExpiry("2026-12-14", now)).toThrow("future");
    expect(() => parseExpiry(now.toISOString(), now)).toThrow("future");
    expect(() => parseExpiry("next week", now)).toThrow("valid");
    expect(() => parseExpiry("2040-01-01", now)).toThrow("5 years");
    expect(() => parseExpiry(123, now)).toThrow("date");
  });
});

describe("isActive", () => {
  it("is active without an end date or before it", () => {
    expect(isActive(null, now)).toBe(true);
    expect(isActive("2026-12-15 10:00:01", now)).toBe(true);
  });
  it("is inactive at or after the end date", () => {
    expect(isActive("2026-12-15 10:00:00", now)).toBe(false);
    expect(isActive("2026-01-01 00:00:00", now)).toBe(false);
  });
});

describe("diffRoles", () => {
  it("returns sorted additions and removals", () => {
    expect(diffRoles(["c", "a", "b"], ["b", "d"])).toEqual({ add: ["a", "c"], remove: ["d"] });
  });
  it("is empty when the sets match regardless of order or duplicates", () => {
    expect(diffRoles(["a", "b", "a"], ["b", "a"])).toEqual({ add: [], remove: [] });
  });
});

describe("sameList", () => {
  it("ignores order and treats undefined as empty", () => {
    expect(sameList(["b", "a"], ["a", "b"])).toBe(true);
    expect(sameList(undefined, [])).toBe(true);
    expect(sameList(["a"], ["a", "b"])).toBe(false);
  });
});

describe("syncGuard", () => {
  it("allows any sync where nobody loses access", () => {
    expect(syncGuard({ portalGrants: 0, checked: 100, losing: 0 })).toEqual({ ok: true });
  });
  it("refuses removals when the portal database is empty, even when forced", () => {
    const r = syncGuard({ portalGrants: 0, checked: 10, losing: 1, force: true });
    expect(r.ok).toBe(false);
  });
  it("allows a few removals", () => {
    expect(syncGuard({ portalGrants: 20, checked: 10, losing: 3 }).ok).toBe(true);
  });
  it("needs force for mass removals", () => {
    expect(syncGuard({ portalGrants: 50, checked: 40, losing: 11 }).ok).toBe(false);
    expect(syncGuard({ portalGrants: 50, checked: 40, losing: 10 }).ok).toBe(true);
    expect(syncGuard({ portalGrants: 50, checked: 40, losing: 11, force: true }).ok).toBe(true);
  });
});
