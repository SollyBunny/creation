interface Map<K, V> {
  getOrInsert(key: K, defaultValue: V): V;
  getOrInsertComputed(key: K, callback: (key: K) => V): V;
}

if (!Map.prototype.getOrInsert) {
  Map.prototype.getOrInsert = function <K, V>(
    this: Map<K, V>,
    key: K,
    defaultValue: V,
  ): V {
    if (this.has(key)) {
      return this.get(key)!;
    }

    this.set(key, defaultValue);
    return defaultValue;
  };
}

if (!Map.prototype.getOrInsertComputed) {
  Map.prototype.getOrInsertComputed = function <K, V>(
    this: Map<K, V>,
    key: K,
    callback: (key: K) => V,
  ): V {
    if (this.has(key)) {
      return this.get(key)!;
    }

    const value = callback(key);
    this.set(key, value);
    return value;
  };
}
