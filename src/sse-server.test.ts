import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

vi.mock("./server.js", () => ({
  createPlanfixServer: vi.fn(),
}));
vi.mock("./helpers.js", () => ({ log: vi.fn() }));

const listenMock = vi.fn();
vi.mock("node:http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:http")>();
  return {
    default: {
      ...actual,
      createServer: vi.fn(() => ({ listen: listenMock })),
    },
  };
});

const savedEnv = { ...process.env };

beforeEach(() => {
  vi.resetModules();
  listenMock.mockClear();
  delete process.env.HOST;
  delete process.env.PORT;
  delete process.env.MCP_AUTH_TOKEN;
});

afterEach(() => {
  process.env = { ...savedEnv };
  vi.restoreAllMocks();
});

describe("sse server entry", () => {
  it("listens on 127.0.0.1:3000 by default", async () => {
    await import("./sse-server.js");
    expect(listenMock).toHaveBeenCalledWith(
      3000,
      "127.0.0.1",
      expect.any(Function),
    );
  });

  it("exits instead of listening on all interfaces without a token", async () => {
    process.env.HOST = "0.0.0.0";
    const exit = vi
      .spyOn(process, "exit")
      .mockImplementation((() => undefined) as never);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await import("./sse-server.js");
    expect(exit).toHaveBeenCalledWith(1);
    expect(error.mock.calls.flat().join(" ")).toMatch(/MCP_AUTH_TOKEN/);
    expect(listenMock).not.toHaveBeenCalled();
  });
});
