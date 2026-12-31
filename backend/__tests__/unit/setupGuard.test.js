/**
 * @jest-environment node
 *
 * The guard only protects a database if setup.js calls it before anything else
 * gets hold of the database.
 */

let mockClientLoaded = false;
jest.mock("../../v2/prisma/client", () => {
  mockClientLoaded = true;
  return {};
});

describe("integration tests setup", () => {
  const original = process.env.DATABASE_URL;
  afterEach(() => {
    process.env.DATABASE_URL = original;
  });

  it("refuses a database that isn't for tests before loading the client", () => {
    process.env.DATABASE_URL = "postgresql://user:password@localhost:5432/linkkk";

    expect(() => jest.isolateModules(() => require("../setup"))).toThrow(/Refusing to run/);
    expect(mockClientLoaded).toBe(false);
  });
});
