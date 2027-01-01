/**
 * @jest-environment node
 */

// PM2 restarts a process that goes over its limit. Only the server has room to grow:
// the machine has less than 2 GB for everything.
const appIn = (file, name) => require(file).apps.find((app) => app.name === name);

describe("Memory at which each process restarts", () => {
  it("is 800 MB for the server", () => {
    const app = appIn("../../ecosystem.config.js", "linkkk-backend-4001");
    expect(app.max_memory_restart).toBe("800M");
  });

  it("is still 500 MB for the web", () => {
    const app = appIn("../../../frontend/ecosystem.config.js", "linkkk-frontend-3001");
    expect(app.max_memory_restart).toBe("500M");
  });
});
