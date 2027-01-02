import { ShrinkeeApiError } from "@shrinkee/sdk";
import { describe, expect, it } from "vitest";
import { adviceFor } from "../src/engine.js";

const error = (status: number, code: string, details: Record<string, unknown> = {}) => new ShrinkeeApiError({ status, code, message: "m", details });

describe("what to do when the API refuses for money", () => {
  it("free amount used up: how many, when it starts again, how to get more", () => {
    const advice = adviceFor(error(402, "API_FREE_LIMIT_REACHED", { limit: 100, used: 100, resets_at: "2027-02-01T00:00:00.000Z" }));
    expect(advice).toContain("100 free images");
    expect(advice).toContain("2027-02-01");
    expect(advice).toContain("turn on API billing at https://shrinkee.com/dashboard/api");
  });

  it("no card and no API billing are two different answers", () => {
    expect(adviceFor(error(402, "PAYMENT_METHOD_REQUIRED"))).toContain("no payment card");
    expect(adviceFor(error(402, "API_SUBSCRIPTION_REQUIRED"))).toContain("no API billing");
  });

  it("an unconfirmed e-mail address has its own advice, not the one for a key", () => {
    expect(adviceFor(error(403, "API_EMAIL_NOT_CONFIRMED"))).toContain("not confirmed");
    expect(adviceFor(error(403, "E_WORKSPACE_MISMATCH"))).toContain("This key may not do that");
  });

  it("the limits of all free use say to try tomorrow, not to wait seconds", () => {
    for (const code of ["API_FREE_IP_LIMIT_REACHED", "API_FREE_DAILY_LIMIT_REACHED"]) {
      expect(adviceFor(error(429, code))).toContain("tomorrow");
    }
  });
});
