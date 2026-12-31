/**
 * @jest-environment node
 */

const { assertDisposableDatabase } = require("../testDatabaseGuard");

const url = (rest) => `postgresql://someone:s3cret@${rest}`;

describe("test database guard", () => {
  it.each([
    url("localhost:55432/linkkk_test"),
    url("127.0.0.1:5432/linkkk_test?schema=public"),
    url("[::1]:5432/linkkk_test"),
    url("localhost:5432/linkkkv2_ci"),
  ])("accepts a local throwaway database (%s)", (databaseUrl) => {
    expect(() => assertDisposableDatabase(databaseUrl)).not.toThrow();
  });

  it.each([
    ["a missing URL", undefined],
    ["an empty URL", ""],
    ["something that isn't a URL", "linkkk_test"],
    ["another engine", "mysql://a:b@localhost:3306/linkkk_test"],
    ["a local database that isn't for tests", url("localhost:5432/linkkk")],
    ["a name that only contains the word", url("localhost:5432/linkkk_test_backup")],
    ["a name that only ends in the letters", url("localhost:5432/latest")],
    ["no database name", url("localhost:5432/")],
    ["a remote host", url("db.example.com:5432/linkkk_test")],
    ["a host that starts like localhost", url("localhost.example.com:5432/linkkk_test")],
    ["a private network host", url("10.0.0.5:5432/linkkk_test")],
    ["a host overridden by parameter", url("localhost:5432/linkkk_test?host=db.example.com")],
  ])("rejects %s", (_, databaseUrl) => {
    expect(() => assertDisposableDatabase(databaseUrl)).toThrow(/Refusing to run/);
  });

  it("never prints the credentials", () => {
    let message = "";
    try {
      assertDisposableDatabase(url("db.example.com:5432/linkkk"));
    } catch (error) {
      message = error.message;
    }
    expect(message).toContain("db.example.com");
    expect(message).not.toMatch(/someone|s3cret/);
  });
});
