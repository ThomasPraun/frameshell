export function activate(api) {
  api.registerGenerationProvider({
    id: "paid-shots",
    models: () => [{ id: "one", duration: { min: 4, max: 8, default: 4 }, aspects: ["16:9"], resolutions: ["720p"], references: {} }],
    estimate: (request) => ({ cost: request.duration * 0.08, currency: "USD" }),
    submit: async () => ({ refused: "this is a test" }),
    status: async () => ({ state: "failed", error: "this is a test" }),
  });
}
