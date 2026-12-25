import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PROSEGRAIN_VERSION, SCHEMA_VERSION } from "./index.js";

describe("@prosegrain/core smoke", () => {
  it("exports version constants", () => {
    assert.equal(PROSEGRAIN_VERSION, "0.1.0");
    assert.equal(SCHEMA_VERSION, "1.0.0");
  });
});
