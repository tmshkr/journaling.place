import { createPgliteTest } from "common/prisma/pgliteTest.ts";
import { describe, expect, it } from "vitest";
import { createTestClient } from "../testClient.ts";

const { prisma, createUser } = createPgliteTest();

async function account(emailNotifications: "prompt_of_the_day"[]) {
  const { id } = await createUser({ emailNotifications });
  const client = createTestClient({ userId: id, salt: null }, { prisma });
  return {
    set: (subscribe: boolean) =>
      client.user.updateNotifications({
        field: "emailNotifications",
        topic: "prompt_of_the_day",
        subscribe,
      }),
    topics: async () =>
      (await prisma.user.findUniqueOrThrow({ where: { id } }))
        .emailNotifications,
  };
}

describe("updateNotifications", () => {
  it("subscribes and unsubscribes", async () => {
    const { set, topics } = await account([]);
    await set(true);
    expect(await topics()).toEqual(["prompt_of_the_day"]);
    await set(false);
    expect(await topics()).toEqual([]);
  });

  it("doesn't add a topic twice", async () => {
    const { set, topics } = await account(["prompt_of_the_day"]);
    await set(true);
    await set(true);
    expect(await topics()).toEqual(["prompt_of_the_day"]);
  });

  it("changes nobody else's topics", async () => {
    const [one, other] = [
      await account(["prompt_of_the_day"]),
      await account(["prompt_of_the_day"]),
    ];
    await one.set(false);
    expect(await other.topics()).toEqual(["prompt_of_the_day"]);
  });
});
