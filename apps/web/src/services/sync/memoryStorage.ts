// Takes the place of `../localForage` in tests, which have no browser storage.
export const cryptoItems = new Map<string, unknown>();

export const cryptoStore = {
  getItem: async (name: string) => cryptoItems.get(name) ?? null,
  setItem: async (name: string, value: unknown) =>
    void cryptoItems.set(name, value),
  removeItem: async (name: string) => void cryptoItems.delete(name),
  keys: async () => [...cryptoItems.keys()],
};
