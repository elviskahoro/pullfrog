import { type } from "arktype";
import { describe, expect, it } from "vitest";
import { CloseCurrent } from "./currentObject.ts";

// regression for reflex-starter-template#121: a PR was closed with no explanation
describe("CloseCurrent", () => {
  it("rejects a close with no comment", () => {
    expect(CloseCurrent({ state_reason: "not_planned" })).toBeInstanceOf(
      type.errors,
    );
  });

  it("rejects an empty comment", () => {
    expect(
      CloseCurrent({ comment: "", state_reason: "not_planned" }),
    ).toBeInstanceOf(type.errors);
  });

  it("accepts a close with an explanation", () => {
    expect(
      CloseCurrent({ comment: "duplicate of #5", state_reason: "duplicate" }),
    ).not.toBeInstanceOf(type.errors);
  });
});
