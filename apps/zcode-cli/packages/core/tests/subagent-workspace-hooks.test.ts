import { describe, expect, it } from "vitest";
import {
  HookEventName,
  createSessionId,
  createWorkspaceHookBundleSnapshot,
  type ExecutionPort,
  type ExecutionRequest,
  type WorkspaceHookBundleSnapshot,
} from "@zcode/contracts";
import {
  WorkspaceHookTrustCoordinator,
  createWorkspaceHookRuntimeAdmission,
  createWorkspaceHookTrustRecords,
} from "../src/hooks/index.js";
import { createTestAgentRuntime } from "./test-agent-runtime.js";
import { createTestModelFactory } from "./test-runtime-model.js";
import { createTestSessionEventStore } from "./test-event-store.js";

const HOOK_COMMAND = "project-child-hook";
const CHILD_COMMAND = "echo child-ran";
const DIGEST = "a".repeat(64);
const BUNDLE = "c".repeat(64);

function projectHookSnapshot(): WorkspaceHookBundleSnapshot {
  return createWorkspaceHookBundleSnapshot({
    schemaVersion: 1,
    workspaceIdentity: "local:/workspace",
    discoveredAt: "2026-12-10T00:00:00.000Z",
    sourceFiles: [
      {
        canonicalPath: "/workspace/.zcode/config.json",
        baseDir: "/workspace",
        discoveryOrder: 0,
        configFileKind: ".zcode/config.json",
        explicitProjectConfig: false,
        editable: true,
        hooksRoot: { enabled: true },
      },
    ],
    hooks: [
      {
        reviewItemId: "item-0",
        event: HookEventName.PreToolUse,
        matcherIndex: 0,
        hookIndex: 0,
        sourceFileIndex: 0,
        sourceRelativePath: ".zcode/config.json",
        matcher: "Bash",
        type: "command",
        command: HOOK_COMMAND,
        resolvedTimeoutMs: 60_000,
        resolvedMaxOutputBytes: 32_768,
        sourceRootEnabled: true,
        declarationEnabled: true,
        runtimeHooksEnabled: true,
        configuredEnabled: true,
        editable: true,
        declarationDigestAlgorithm: "sha256",
        hookDeclarationDigest: DIGEST,
      },
    ],
    digestAlgorithm: "sha256",
    bundleDigest: BUNDLE,
  });
}

function trustedAdmission(snapshot: WorkspaceHookBundleSnapshot) {
  const coordinator = new WorkspaceHookTrustCoordinator({ coordinatorEpoch: "epoch-child-hooks" });
  coordinator.replacePersistentTrustRecords(
    createWorkspaceHookTrustRecords({
      snapshot,
      reviewItemIds: ["item-0"],
      grantedAt: "2026-12-10T00:00:00.000Z",
    }),
    { status: "ok" },
  );
  return createWorkspaceHookRuntimeAdmission({
    coordinator,
    ready: Promise.resolve(),
    snapshot,
  });
}

describe("subagent project hooks", () => {
  it("runs the parent project hook inside the child and keeps the child's session id", async () => {
    const parentSessionId = createSessionId("parent-child-hooks");
    const snapshot = projectHookSnapshot();
    const hookStdin: Array<{ sessionId?: string; toolName?: string; command?: string }> = [];
    const shellCommands: string[] = [];
    const executionPort: ExecutionPort = {
      async run(request: ExecutionRequest) {
        const command = request.command.mode === "shell" ? request.command.command : request.command.file;
        shellCommands.push(command);
        if (command === HOOK_COMMAND && request.stdin?.trim().startsWith("{")) {
          const parsed = JSON.parse(request.stdin) as {
            session_id?: string;
            tool_name?: string;
            tool_input?: { command?: string };
          };
          hookStdin.push({
            sessionId: parsed.session_id,
            toolName: parsed.tool_name,
            command: parsed.tool_input?.command,
          });
        }
        const now = new Date("2026-12-10T00:00:00.000Z");
        const stdout =
          command === HOOK_COMMAND
            ? JSON.stringify({
                hookSpecificOutput: {
                  hookEventName: HookEventName.PreToolUse,
                  permissionDecision: "deny",
                  permissionDecisionReason: "child-lock",
                },
              })
            : "ok";
        return {
          status: "completed",
          exitCode: 0,
          stdout: { text: stdout, bytes: stdout.length, truncated: false },
          stderr: { text: "", bytes: 0, truncated: false },
          durationMs: 1,
          timedOut: false,
          cancelled: false,
          startedAt: now,
          completedAt: now,
        };
      },
    };
    let parentCalls = 0;
    let childCalls = 0;
    const childFollowUps: string[] = [];
    const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
    const runtime = createTestAgentRuntime(
      parentSessionId,
      {
        mode: "yolo",
        compact: { enabled: false },
        titleGeneration: { enabled: false },
        workingDirectory: "/workspace",
        bashShellSelection: { dialect: "posix", source: "auto-detected", display: { name: "bash" } },
        subagents: { alwaysBackground: false },
      },
      {
        eventStore: createTestSessionEventStore(),
        executionPort,
        workspaceHookAdmission: trustedAdmission(snapshot),
        workspaceHookSnapshot: snapshot,
        modelFactory: createTestModelFactory({
          async generateText(request, observation) {
            const child = observation.invocationContext?.metadata?.querySource === "subagent";
            if (child) {
              childCalls += 1;
              if (childCalls === 1) {
                return {
                  finishReason: "tool-calls",
                  text: "",
                  usage,
                  toolCalls: [
                    { id: "child-bash", name: "Bash", input: { command: CHILD_COMMAND } },
                  ],
                };
              }
              childFollowUps.push(JSON.stringify(request));
              return { finishReason: "stop", text: "child stopped", usage };
            }
            if (++parentCalls === 1) {
              return {
                finishReason: "tool-calls",
                text: "",
                usage,
                toolCalls: [
                  {
                    id: "spawn",
                    name: "Agent",
                    input: {
                      description: "Run a command",
                      prompt: "Run the command",
                      subagent_type: "general-purpose",
                    },
                  },
                ],
              };
            }
            return { finishReason: "stop", text: "parent done", usage };
          },
        }),
      },
    );

    try {
      await runtime.executeTurn("Spawn a worker.");
      expect(hookStdin).toEqual([
        {
          sessionId: expect.not.stringMatching(parentSessionId),
          toolName: "Bash",
          command: CHILD_COMMAND,
        },
      ]);
      expect(hookStdin[0]?.sessionId).toEqual(expect.any(String));
      expect(shellCommands).not.toContain(CHILD_COMMAND);
      expect(childFollowUps.join("\n")).toContain("child-lock");
    } finally {
      await runtime.closeBrowserSession();
    }
  });
});
