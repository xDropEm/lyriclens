import { describe, expect, it } from "vitest";
import { hello } from "./index.js";

describe("hello", () => {
  it("greets LyricLens by default", () => {
    expect(hello()).toBe("Hello from @lyriclens/core, LyricLens!");
  });

  it("greets a given name", () => {
    expect(hello("tester")).toBe("Hello from @lyriclens/core, tester!");
  });
});
