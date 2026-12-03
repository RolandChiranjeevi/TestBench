import "./env.ts";
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { notesField, parseNotes, splitSteps, stepRows, stepsText, STEP_LIMITS } from "../server/bugsteps.ts";
import { hashOf } from "../server/auditcommon.ts";

describe("the steps of a bug: an action, and what was expected and what happened there", () => {
  it("keeps strings as they are and gives no notes when no step has any, so nothing that compares them changes", () => {
    const r = splitSteps(["Open /cart", "  Press Checkout  ", ""]);
    assert.deepEqual(r, { steps: ["Open /cart", "Press Checkout"], notes: [] });
  });

  it("takes an object per step, lines the notes up with the steps, and drops a step with no action", () => {
    const r = splitSteps(["Open /cart", { action: "Type letters in Zip", expected: "A refusal", actual: "It continued" }, { action: " ", expected: "orphan" }, { action: "Press Continue" }]);
    assert.deepEqual(r.steps, ["Open /cart", "Type letters in Zip", "Press Continue"]);
    assert.deepEqual(r.notes, [{ expected: "", actual: "" }, { expected: "A refusal", actual: "It continued" }, { expected: "", actual: "" }]);
  });

  it("cuts a long text and a long list to the limits", () => {
    const long = "x".repeat(STEP_LIMITS.text + 50);
    const r = splitSteps([{ action: long, expected: long, actual: long }, ...Array.from({ length: STEP_LIMITS.count + 5 }, (_, i) => `s${i}`)]);
    assert.equal(r.steps.length, STEP_LIMITS.count);
    assert.equal(r.steps[0].length, STEP_LIMITS.text);
    assert.equal(r.notes[0].expected.length, STEP_LIMITS.text);
  });

  it("reads stored notes safely: a damaged value is no notes, a missing one is empty text", () => {
    assert.deepEqual(parseNotes("not json"), []);
    assert.deepEqual(parseNotes('{"a":1}'), []);
    assert.deepEqual(parseNotes('[{"expected":"a"},{"actual":3},null]'), [{ expected: "a", actual: "" }, { expected: "", actual: "" }, { expected: "", actual: "" }]);
  });

  it("makes one row per step for a screen, with empty text where there is no note, and the text for a diff", () => {
    assert.deepEqual(stepRows(["a", "b"], []), [{ action: "a", expected: "", actual: "" }, { action: "b", expected: "", actual: "" }]);
    assert.deepEqual(stepRows(["a", "b"], [{ expected: "e", actual: "" }]), [{ action: "a", expected: "e", actual: "" }, { action: "b", expected: "", actual: "" }]);
    assert.equal(stepsText(["a", "b"], [{ expected: "e", actual: "x" }, { expected: "", actual: "" }]), "a | expected: e | actual: x\nb");
    assert.equal(stepsText(["a", "b"], []), "a\nb", "without notes it is the old text: the actions, one per line");
  });

  it("leaves stepNotes out of a payload when there are none, so the content hash of a bug without per-step text is the one it always had", () => {
    const base = { title: "T", steps: ["a"], expected: "", actual: "" };
    assert.equal(hashOf({ ...base, ...notesField([]) }), hashOf(base));
    assert.notEqual(hashOf({ ...base, ...notesField([{ expected: "e", actual: "" }]) }), hashOf(base));
  });
});
