import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../config.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../config.js")>()),
  PLANFIX_DRY_RUN: false,
  PLANFIX_FIELD_IDS: {},
}));

vi.mock("../customFieldsConfig.js", () => ({
  customFieldsConfig: {
    contactFields: [
      {
        id: 783,
        argName: "resident",
        type: "enum",
        values: ["Не резидент", "В процессе", "Резидент"],
        default: "В процессе",
      },
    ],
  },
  proxyUrl: "",
}));

vi.mock("../helpers.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../helpers.js")>()),
  planfixRequest: vi.fn(),
  log: vi.fn(),
}));

import { planfixRequest } from "../helpers.js";
import { updatePlanfixContact } from "./planfix_update_contact.js";

const mockRequest = vi.mocked(planfixRequest);

describe("planfix_update_contact: custom field defaults", () => {
  let stored: unknown;

  beforeEach(() => {
    mockRequest.mockImplementation(async (args) =>
      args.method === "GET"
        ? {
            contact: {
              id: 1,
              name: "John",
              customFieldData: [{ field: { id: 783 }, value: stored }],
            },
          }
        : {},
    );
  });
  afterEach(() => {
    vi.clearAllMocks();
  });

  const written = () =>
    mockRequest.mock.calls
      .filter(([args]) => args.method !== "GET")
      .flatMap(([args]) => args.body?.customFieldData);

  it.each([
    ["filled", ["Резидент"]],
    ["empty", null],
  ])("leaves a %s field alone on a repeated lead", async (_, value) => {
    stored = value;
    const result = await updatePlanfixContact({ contactId: 1, name: "John" });
    expect(result.error).toBeUndefined();
    expect(written()).toEqual([]);
  });

  it("writes a value passed explicitly", async () => {
    stored = null;
    await updatePlanfixContact({
      contactId: 1,
      resident: "Резидент",
    } as Parameters<typeof updatePlanfixContact>[0]);
    expect(written()).toEqual([{ field: { id: 783 }, value: "Резидент" }]);
  });
});
