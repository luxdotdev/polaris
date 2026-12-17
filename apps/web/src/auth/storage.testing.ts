export class RendererStorage extends Map<string, string> {
  get length() {
    return this.size;
  }

  key(index: number) {
    return [...this.keys()][index] ?? null;
  }

  removeItem(key: string) {
    this.delete(key);
  }

  getItem(key: string) {
    return this.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.set(key, value);
  }
}
