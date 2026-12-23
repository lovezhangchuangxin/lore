const instance = (globalThis.__loreHotCounter = (globalThis.__loreHotCounter ?? 0) + 1);

export default {
  name: "hot-mod",
  inject: ["slots"],
  apply(ctx) {
    ctx.slots.register({
      name: "test.list",
      id: "hot",
      value: `v${instance}`,
    });
  },
};
