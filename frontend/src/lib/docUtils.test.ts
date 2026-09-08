import { describe, expect, it } from "vitest";

import { commandBodyFromEditorDraft, fileNameFromPath, generateTOC, headingDisplayText, headingIdFromText, normalizeHomeBodyForSave, parseTaskfileYaml } from "./docUtils";

describe("docUtils", () => {
  it("normalizes heading text into stable ids", () => {
    expect(headingIdFromText("  Hello, Flow World!  ")).toBe("hello-flow-world");
    expect(headingIdFromText("***")).toBe("item");
  });

  it("uses the shared heading id helper when generating a table of contents", () => {
    expect(generateTOC("# Hello, Flow World!\n## Next Step\n")).toEqual([
      { level: 1, text: "Hello, Flow World!", id: "hello-flow-world" },
      { level: 2, text: "Next Step", id: "next-step" },
    ]);
  });

  it("strips inline markup from heading display text", () => {
    expect(headingDisplayText("**Bold** and _italic_")).toBe("Bold and italic");
    expect(headingDisplayText("Plan `code` review")).toBe("Plan code review");
    expect(headingDisplayText("[label](https://example.com)")).toBe("label");
    expect(headingDisplayText("![alt](image.png) caption")).toBe("alt caption");
    expect(headingDisplayText("<span data-x=\"1\">Styled</span> heading")).toBe("Styled heading");
    expect(headingDisplayText("See [[target-node]] here")).toBe("See target-node here");
    expect(headingDisplayText("~~done~~ next")).toBe("done next");
    expect(headingDisplayText("my_var stays intact")).toBe("my_var stays intact");
  });

  it("keeps toc ids derived from raw heading text while displaying plain text", () => {
    expect(generateTOC('## <span style="color:red">Status</span> **Update**\n')).toEqual([
      { level: 2, text: "Status Update", id: "span-style-color-red-status-span-update" },
    ]);
  });

  it("extracts the file name from slash-separated paths", () => {
    expect(fileNameFromPath("graphs/execution/task.md")).toBe("task.md");
    expect(fileNameFromPath("note.md")).toBe("note.md");
  });

  it("parses task entries without treating nested keys as tasks", () => {
    const yaml = [
      "version: '3'",
      "",
      "tasks:",
      "  default:",
      "    desc: Say hello",
      "    cmds:",
      "      - echo one",
      "      - echo two",
      "  build:",
      "    deps: [test]",
      "    cmds:",
      "      - go build",
      "    env:",
      "      FOO: bar",
    ].join("\n");
    expect(parseTaskfileYaml(yaml)).toEqual([
      { name: "default", desc: "Say hello" },
      { name: "build", desc: "" },
    ]);
  });

  it("stops the tasks section at a shallower key", () => {
    const yaml = ["tasks:", "  default:", "    cmds:", "      - echo one", "version: '3'"].join("\n");
    expect(parseTaskfileYaml(yaml)).toEqual([{ name: "default", desc: "" }]);
  });

  it("ignores comments, blank lines, and list items inside task bodies", () => {
    const yaml = [
      "tasks:",
      "  # comment at task level",
      "  default:",
      "    # nested comment",
      "    cmds:",
      "      - echo one",
      "",
      "  second:",
      "    desc: Two",
    ].join("\n");
    expect(parseTaskfileYaml(yaml)).toEqual([
      { name: "default", desc: "" },
      { name: "second", desc: "Two" },
    ]);
  });

  it("recomposes the body from an editor draft while preserving the Output section", () => {
    const previous = "```yaml\nversion: '3'\n\ntasks:\n  default:\n    cmds:\n      - echo hi\n```\n\n## Output\n\nold output\n";
    const draft = "```yaml\nversion: '3'\n\ntasks:\n  default:\n    cmds:\n      - echo hi there\n```";
    const next = commandBodyFromEditorDraft(draft, previous);
    expect(next).toBe("```yaml\nversion: '3'\n\ntasks:\n  default:\n    cmds:\n      - echo hi there\n```\n\n## Output\n\nold output\n");
    // The run path parses the YAML from the composed body.
    expect(parseTaskfileYaml(next)).toEqual([{ name: "default", desc: "" }]);
  });

  it("keeps the previous Taskfile when the draft has no yaml block yet", () => {
    const previous = "```yaml\ntasks:\n  default:\n    cmds:\n      - echo hi\n```\n\n## Output\n\nhello\n";
    // Mid-edit drafts can transiently lose the fenced block; the previous
    // Taskfile must survive so an in-progress edit cannot gut the runner.
    expect(commandBodyFromEditorDraft("", previous)).toBe("```yaml\ntasks:\n  default:\n    cmds:\n      - echo hi\n```\n\n## Output\n\nhello\n");
  });

  it("normalizes Home body saves when content is only empty paragraphs", () => {
    expect(normalizeHomeBodyForSave("<p><br></p>\n")).toBe("");
    expect(normalizeHomeBodyForSave("<p><br></p>\n<p><br></p>\n")).toBe("");
    expect(normalizeHomeBodyForSave("<p>Home</p>\n")).toBe("<p>Home</p>\n");
  });
});