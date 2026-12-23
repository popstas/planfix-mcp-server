import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";

vi.mock("./planfix_search_lead_task.js", () => ({
  searchLeadTask: vi.fn().mockResolvedValue({
    taskId: 0,
    clientId: 2,
    url: "",
    clientUrl: "",
    assignees: { users: [] },
    firstName: "",
    lastName: "",
    agencyId: undefined,
    found: true,
  }),
}));

vi.mock("./planfix_create_contact.js", () => ({
  createPlanfixContact: vi.fn(),
}));

vi.mock("./planfix_update_contact.js", () => ({
  updatePlanfixContact: vi.fn().mockResolvedValue({ contactId: 2 }),
}));

vi.mock("./planfix_search_task.js", () => ({
  searchPlanfixTask: vi
    .fn()
    .mockResolvedValue({ taskId: 0, assignees: { users: [] } }),
}));

vi.mock("./planfix_create_lead_task.js", () => ({
  createLeadTask: vi.fn().mockResolvedValue({ taskId: 3 }),
}));

vi.mock("./planfix_create_comment.js", () => ({
  createComment: vi.fn().mockResolvedValue({ commentId: 77 }),
}));

vi.mock("./planfix_update_lead_task.js", () => ({
  updateLeadTask: vi.fn().mockResolvedValue({ taskId: 3 }),
}));

vi.mock("./planfix_search_manager.js", () => ({
  searchManager: vi.fn().mockResolvedValue({ managerId: null }),
}));

vi.mock("../customFieldsConfig.js", () => ({
  customFieldsConfig: { leadTaskFields: [], contactFields: [] },
  webhookConfig: {
    enabled: false,
    url: "",
    token: "",
    skipPlanfixApi: false,
  },
  proxyUrl: "",
}));

import { updatePlanfixContact } from "./planfix_update_contact.js";
import { createPlanfixContact } from "./planfix_create_contact.js";
import { searchLeadTask } from "./planfix_search_lead_task.js";
import { createLeadTask } from "./planfix_create_lead_task.js";
import { createComment } from "./planfix_create_comment.js";
import { searchPlanfixTask } from "./planfix_search_task.js";
import { updateLeadTask } from "./planfix_update_lead_task.js";
import {
  addToLeadTask,
  AddToLeadTaskOutputSchema,
} from "./planfix_add_to_lead_task.js";
import { webhookConfig } from "../customFieldsConfig.js";

const mockUpdate = vi.mocked(updatePlanfixContact);
const mockCreate = vi.mocked(createPlanfixContact);
const mockSearch = vi.mocked(searchLeadTask);
const mockCreateLeadTask = vi.mocked(createLeadTask);
const mockSearchTask = vi.mocked(searchPlanfixTask);

describe("planfix_add_to_lead_task", () => {
  beforeEach(() => {
    process.env.PLANFIX_LEAD_TEMPLATE_ID = "42";
  });

  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    webhookConfig.enabled = false;
    webhookConfig.url = "";
    webhookConfig.token = "";
    webhookConfig.skipPlanfixApi = false;
  });

  it("calls updatePlanfixContact when contact exists", async () => {
    const args = { name: "John Doe", description: "Test" };
    const res = await addToLeadTask(args as any);
    expect(res.clientId).toBe(2);
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ contactId: 2 }),
    );
  });

  it("threads additionalEmails into search and update", async () => {
    const args = {
      name: "John Doe",
      description: "Test",
      email: "john@example.com",
      additionalEmails: ["alt@example.com"],
    };
    await addToLeadTask(args as any);
    expect(mockSearch).toHaveBeenCalledWith(
      expect.objectContaining({ additionalEmails: ["alt@example.com"] }),
    );
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        contactId: 2,
        additionalEmails: ["alt@example.com"],
      }),
    );
  });

  it("does not create a contact when the search failed rather than missed, but still captures the lead", async () => {
    mockSearch.mockResolvedValueOnce({
      taskId: 0,
      clientId: 0,
      url: "",
      clientUrl: "",
      assignees: { users: [] },
      firstName: "",
      lastName: "",
      agencyId: undefined,
      totalTasks: 0,
      error: "filter 4221 rejected",
      found: false,
    });

    const res = await addToLeadTask({
      name: "Jane Roe",
      description: "Test",
      email: "jane@example.com",
    } as any);

    expect(mockCreate).not.toHaveBeenCalled();
    // A rejected filter must not cost the lead itself: the task is still
    // created, unlinked, with the search error surfaced to the caller.
    expect(mockCreateLeadTask).toHaveBeenCalledWith(
      expect.objectContaining({ clientId: 0 }),
    );
    expect(res.clientId).toBe(0);
    expect(res.error).toContain("filter 4221 rejected");
  });

  it("does not create a lead when the lead search failed rather than missed", async () => {
    mockSearch.mockResolvedValueOnce({
      taskId: 0,
      clientId: 24040,
      url: "",
      clientUrl: "",
      assignees: { users: [] },
      firstName: "",
      lastName: "",
      agencyId: undefined,
      totalTasks: 0,
      error: "Error searching for tasks: timeout",
      taskSearchError: "Error searching for tasks: timeout",
      found: false,
    });

    const res = await addToLeadTask({
      name: "Creo",
      description: "Test",
    } as any);

    expect(mockCreateLeadTask).not.toHaveBeenCalled();
    expect(res.taskId).toBe(0);
    expect(res.clientId).toBe(24040);
    expect(res.error).toContain("Error searching for tasks: timeout");
  });

  it("does not create a lead when the fallback title search failed", async () => {
    mockSearchTask.mockResolvedValueOnce({
      taskId: 0,
      found: false,
      error: "Error searching for tasks: timeout",
    } as any);

    const res = await addToLeadTask({
      name: "John Doe",
      title: "Lead John Doe",
      description: "Test",
    } as any);

    expect(mockSearchTask).toHaveBeenCalledWith({
      taskTitle: "Lead John Doe",
      templateId: 42,
      exactTitle: true,
    });
    expect(mockCreateLeadTask).not.toHaveBeenCalled();
    expect(res.taskId).toBe(0);
    expect(res.error).toContain("timeout");
  });

  it("searches the title fallback only among leads, by exact title", async () => {
    mockSearchTask.mockResolvedValueOnce({
      taskId: 892373,
      assignees: { users: [] },
      found: true,
    } as any);

    await addToLeadTask({
      name: "Анастасия Талакина",
      title: "Работа с клиентом Анастасия Талакина",
      description: "Test",
    } as any);

    expect(mockSearchTask).toHaveBeenCalledTimes(1);
    expect(mockSearchTask).toHaveBeenCalledWith({
      taskTitle: "Работа с клиентом Анастасия Талакина",
      templateId: 42,
      exactTitle: true,
    });
    // The found lead gets the request as a comment instead of a new lead
    expect(mockCreateLeadTask).not.toHaveBeenCalled();
    expect(vi.mocked(createComment)).toHaveBeenCalledWith(
      expect.objectContaining({ taskId: 892373 }),
    );
  });

  it("skips the title fallback when the lead template is not configured", async () => {
    delete process.env.PLANFIX_LEAD_TEMPLATE_ID;

    const res = await addToLeadTask({
      name: "John Doe",
      title: "Lead John Doe",
      description: "Test",
    } as any);

    expect(mockSearchTask).not.toHaveBeenCalled();
    expect(mockCreateLeadTask).toHaveBeenCalled();
    expect(res.taskId).toBe(3);
  });

  it("threads additionalEmails into createPlanfixContact when contact is missing", async () => {
    mockSearch.mockResolvedValueOnce({
      taskId: 0,
      clientId: 0,
      url: "",
      clientUrl: "",
      assignees: { users: [] },
      firstName: "",
      lastName: "",
      agencyId: undefined,
      totalTasks: 0,
      found: false,
    });
    mockCreate.mockResolvedValueOnce({ contactId: 7 });

    await addToLeadTask({
      name: "Jane Roe",
      description: "Test",
      email: "jane@example.com",
      additionalEmails: ["second@example.com"],
    } as any);

    expect(mockCreate).toHaveBeenCalledWith(
      expect.objectContaining({ additionalEmails: ["second@example.com"] }),
    );
    expect(mockUpdate).not.toHaveBeenCalled();
  });

  it("omitting additionalEmails leaves it undefined on update", async () => {
    await addToLeadTask({ name: "John Doe", description: "Test" } as any);
    expect(mockUpdate).toHaveBeenCalledWith(
      expect.objectContaining({ additionalEmails: undefined }),
    );
  });

  it("surfaces updatePlanfixContact errors in the result", async () => {
    mockUpdate.mockResolvedValueOnce({
      contactId: 0,
      error: "Field 124 is read-only",
    });

    const res = await addToLeadTask({
      name: "John Doe",
      description: "Test",
      additionalEmails: ["alt@example.com"],
    } as any);

    expect(res.error).toBe("Field 124 is read-only");
    expect(res.clientId).toBe(2);
  });

  it("keeps contact update errors when the lead task creation also fails", async () => {
    mockUpdate.mockResolvedValueOnce({
      contactId: 0,
      error: "Field 124 is read-only",
    });
    mockCreateLeadTask.mockResolvedValueOnce({
      taskId: 0,
      error: "task create failed",
    });

    const res = await addToLeadTask({
      name: "John Doe",
      description: "Test",
      additionalEmails: ["alt@example.com"],
    } as any);

    expect(res.error).toBe("Field 124 is read-only\ntask create failed");
  });

  it("keeps contact update errors when the planfix API is skipped", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ taskId: 321 }),
    });
    vi.stubGlobal("fetch", fetchMock);
    webhookConfig.enabled = true;
    webhookConfig.url = "https://example.com/hook";
    webhookConfig.token = "secret";
    webhookConfig.skipPlanfixApi = true;
    mockUpdate.mockResolvedValueOnce({
      contactId: 0,
      error: "Field 124 is read-only",
    });

    const res = await addToLeadTask({
      name: "John Doe",
      description: "Test",
    } as any);

    expect(res.error).toBe("Field 124 is read-only");
  });

  it("returns no error when the contact update succeeds", async () => {
    const res = await addToLeadTask({
      name: "John Doe",
      description: "Test",
    } as any);
    expect(res.error).toBeUndefined();
  });

  it("uses template from config when title is missing", async () => {
    const original = await import("../config.js");
    vi.resetModules();
    vi.doMock("../config.js", () => ({
      ...original,
      PLANFIX_TASK_TITLE_TEMPLATE: "Lead {email}",
    }));
    const { addToLeadTask: addWithTemplate } = await import(
      "./planfix_add_to_lead_task.js"
    );

    await addWithTemplate({
      email: "test@example.com",
      description: "d",
    } as any);
    expect(mockCreateLeadTask).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Lead test@example.com" }),
    );
    vi.resetModules();
  });

  it("sends webhook payload before creating lead task", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ taskId: 999 }),
    });
    vi.stubGlobal("fetch", fetchMock);
    webhookConfig.enabled = true;
    webhookConfig.url = "https://example.com/hook";
    webhookConfig.token = "secret";

    await addToLeadTask({
      name: "John Doe",
      description: "Test",
      email: "john@example.com",
    } as any);

    expect(fetchMock).toHaveBeenCalledWith("https://example.com/hook", {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Content-Type": "application/json",
        api_key: "secret",
      },
      body: JSON.stringify({
        name: "John Doe",
        description: "Test",
        email: "john@example.com",
        Description: "Test",
        UserName: "John Doe",
      }),
    });
    expect(mockCreateLeadTask).toHaveBeenCalled();
  });

  it("skips planfix API when webhook skipPlanfixApi is enabled", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      json: async () => ({ taskId: 321 }),
    });
    vi.stubGlobal("fetch", fetchMock);
    webhookConfig.enabled = true;
    webhookConfig.url = "https://example.com/hook";
    webhookConfig.token = "secret";
    webhookConfig.skipPlanfixApi = true;

    const result = await addToLeadTask({
      name: "John Doe",
      description: "Test",
    } as any);

    expect(result).toEqual({ taskId: 321, clientId: 2 });
    expect(mockCreateLeadTask).not.toHaveBeenCalled();
  });

  describe("repeated request into an existing lead", () => {
    const foundLead = {
      taskId: 3,
      clientId: 2,
      url: "",
      clientUrl: "",
      assignees: { users: [] },
      firstName: "",
      lastName: "",
      agencyId: undefined,
      totalTasks: 1,
      found: true,
    };
    const args = { name: "John Doe", description: "Test" };

    it("reports a comment that was not saved, and keeps the lead id", async () => {
      mockSearch.mockResolvedValueOnce(foundLead);
      vi.mocked(createComment).mockResolvedValueOnce({
        commentId: 0,
        error: "Error creating comment: 503",
      });

      const res = await addToLeadTask(args as any);

      expect(res.taskId).toBe(3);
      expect(res.error).toBe("Error creating comment: 503");
    });

    it("keeps the comment error when the lead update fails too", async () => {
      mockSearch.mockResolvedValueOnce(foundLead);
      vi.mocked(createComment).mockResolvedValueOnce({
        commentId: 0,
        error: "comment failed",
      });
      vi.mocked(updateLeadTask).mockResolvedValueOnce({
        taskId: 0,
        error: "update failed",
      });

      const res = await addToLeadTask(args as any);

      expect(res.error).toBe("comment failed\nupdate failed");
    });

    it("still links the saved comment when only the lead update fails", async () => {
      mockSearch.mockResolvedValueOnce(foundLead);
      vi.mocked(updateLeadTask).mockResolvedValueOnce({
        taskId: 0,
        error: "update failed",
      });

      const res = await addToLeadTask(args as any);

      expect(res.error).toBe("update failed");
      expect(res.url).toContain("comment=77");
    });

    it("returns isNew=false for a comment and isNew=true for a new lead", async () => {
      mockSearch.mockResolvedValueOnce(foundLead);
      const repeated = await addToLeadTask(args as any);
      const created = await addToLeadTask(args as any);

      expect(repeated.isNew).toBe(false);
      expect(created.isNew).toBe(true);
      expect(AddToLeadTaskOutputSchema.parse(created).isNew).toBe(true);
    });

    it("returns isNew=false when the lead is found only by title", async () => {
      mockSearchTask.mockResolvedValueOnce({
        taskId: 3,
        assignees: { users: [] },
      } as any);

      const res = await addToLeadTask({ ...args, title: "John's lead" } as any);

      expect(res.isNew).toBe(false);
      expect(mockCreateLeadTask).not.toHaveBeenCalled();
    });
  });

  describe("parallel requests", () => {
    const args = { name: "John Doe", description: "Test" };

    it("starts the next request only after the previous one is done", async () => {
      const events: string[] = [];
      mockCreateLeadTask.mockImplementationOnce(async () => {
        events.push("create 1");
        await new Promise((r) => setTimeout(r, 20));
        events.push("done 1");
        return { taskId: 3 };
      });
      mockSearch
        .mockImplementationOnce(async () => {
          events.push("search 1");
          return { taskId: 0, clientId: 2, found: true } as any;
        })
        .mockImplementationOnce(async () => {
          events.push("search 2");
          return { taskId: 3, clientId: 2, found: true } as any;
        });

      const [first, second] = await Promise.all([
        addToLeadTask(args as any),
        addToLeadTask(args as any),
      ]);

      expect(events).toEqual(["search 1", "create 1", "done 1", "search 2"]);
      expect([first.isNew, second.isNew]).toEqual([true, false]);
    });

    it("does not let a hung request block the next one forever", async () => {
      vi.useFakeTimers();
      try {
        mockSearch.mockImplementationOnce(() => new Promise(() => {}));
        void addToLeadTask(args as any);
        const next = addToLeadTask(args as any);
        await vi.advanceTimersByTimeAsync(60_000);
        expect((await next).taskId).toBe(3);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
