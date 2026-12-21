import { describe, expect, it } from "vitest";
import { stateDir } from "../src/state-dir.ts";

describe("state directory", () => {
  it("reads STATE_DIR and falls back to state/", () => {
    expect(stateDir({ STATE_DIR: "state-dev" })).toBe("state-dev");
    expect(stateDir({ STATE_DIR: " " })).toBe("state");
    expect(stateDir({})).toBe("state");
  });

  it("is never state/ under test", () => {
    expect(stateDir()).not.toBe("state");
  });
});
