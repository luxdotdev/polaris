export class RendererStorage extends Map<string, string> {
  getItem(key: string) {
    return this.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.set(key, value);
  }
}
