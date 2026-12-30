/** Reads the format Minecraft saves nearly everything in. */

const SIZES = [0, 1, 2, 4, 8, 4, 8];

export class Nbt {
  /** With `wanted`, only tags of these names are read, which is several times as fast. */
  constructor(data, wanted = null) {
    this.data = data;
    this.wanted = wanted;
    this.at = 0;
  }

  read() {
    const type = this.data[this.at++];
    this.text();
    return this.value(type);
  }

  text() {
    const { data } = this;
    const length = data.readUInt16BE(this.at);
    const start = this.at + 2;
    this.at = start + length;
    return data.toString('utf8', start, this.at);
  }

  length() {
    this.at += 4;
    return this.data.readInt32BE(this.at - 4);
  }

  value(type) {
    const { data } = this;
    if (type >= 1 && type <= 6) {
      const { at } = this;
      this.at += SIZES[type];
      switch (type) {
        case 1: return data.readInt8(at);
        case 2: return data.readInt16BE(at);
        case 3: return data.readInt32BE(at);
        case 4: return data.readBigInt64BE(at);
        case 5: return data.readFloatBE(at);
        default: return data.readDoubleBE(at);
      }
    }
    switch (type) {
      case 8: return this.text();
      case 9: {
        const inner = data[this.at++];
        const length = this.length();
        const list = [];
        for (let i = 0; i < length; i += 1) list.push(this.value(inner));
        return list;
      }
      case 10: {
        const object = {};
        for (;;) {
          const inner = data[this.at++];
          if (inner === 0) return object;
          const name = this.text();
          if (this.wanted && !this.wanted.has(name)) this.skip(inner);
          else object[name] = this.value(inner);
        }
      }
      // Numbers in arrays stay as they are saved.
      case 7: case 11: case 12: {
        const length = this.length() * (type === 7 ? 1 : type === 11 ? 4 : 8);
        this.at += length;
        return data.subarray(this.at - length, this.at);
      }
      default: throw new Error('The file is damaged');
    }
  }

  skip(type) {
    const { data } = this;
    if (type >= 1 && type <= 6) this.at += SIZES[type];
    else if (type === 8) this.at += 2 + data.readUInt16BE(this.at);
    else if (type === 9) {
      const inner = data[this.at++];
      const length = this.length();
      if (inner >= 1 && inner <= 6) this.at += length * SIZES[inner];
      else for (let i = 0; i < length; i += 1) this.skip(inner);
    } else if (type === 10) {
      for (let inner = data[this.at++]; inner !== 0; inner = data[this.at++]) {
        this.at += 2 + data.readUInt16BE(this.at);
        this.skip(inner);
      }
    } else if (type === 7 || type === 11 || type === 12) {
      const length = this.length();
      this.at += length * (type === 7 ? 1 : type === 11 ? 4 : 8);
    } else throw new Error('The file is damaged');
  }
}
