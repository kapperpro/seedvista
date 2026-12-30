import * as THREE from 'three';
import { packLayers, type TextureLayer } from '../assets/blocks.ts';

/** Every instance is a quad, see QuadData. The vertices only tell which corner they are. */
const QUADS = `attribute vec4 quadPlace;
  attribute vec2 quadSize;
  attribute vec4 quadColor;
  // Only a square is shown: its corner and size, and 2. Without this attribute it is (0, 0, 0, 1).
  attribute vec4 quadPart;
  // Bits: which corners of quads facing up, down, west, east, north and south are at the far end.
  const int QUAD_U[6] = int[6](12, 12, 6, 9, 9, 6);
  const int QUAD_V[6] = int[6](6, 9, 12, 12, 12, 12);
  const vec3 QUAD_NORMALS[6] = vec3[6](vec3(0., 1., 0.), vec3(0., -1., 0.), vec3(-1., 0., 0.), vec3(1., 0., 0.), vec3(0., 0., -1.), vec3(0., 0., 1.));
  vec3 quadCorner() {
    int face = int(quadColor.a + 0.5);
    int corner = int(position.x + 0.5);
    float u = float((QUAD_U[face] >> corner) & 1) * quadPlace.w;
    float v = float((QUAD_V[face] >> corner) & 1) * quadSize.x;
    vec3 place = quadPlace.xyz + (face < 2 ? vec3(u, 0., v) : face < 4 ? vec3(0., v, u) : vec3(u, v, 0.));
    if (quadPart.w < 1.5) return place;
    // Quads outside collapse to nothing, except for walls right at the edge.
    vec2 low = quadPart.xy, high = quadPart.xy + quadPart.z;
    bool isOutside = face >= 4 ? place.z < low.y || place.z > high.y : face >= 2 && (place.x < low.x || place.x > high.x);
    if (isOutside) return vec3(low.x, place.y, low.y) * vec3(1., 0., 1.);
    place.xz = clamp(place.xz, low, high);
    return place;
  }
  `;

/** Textures there is room for at first where more follow; all graphics cards take as many. */
const ROOM = 256;

/** Materials for solid blocks and fluids, which share one texture array holding a layer per block face. */
export class BlockMaterials {
  readonly solid: THREE.MeshLambertMaterial;
  readonly fluid: THREE.MeshLambertMaterial;
  /** For shadows. */
  readonly depth = new THREE.MeshDepthMaterial();
  private readonly anisotropy: number;
  private readonly hasHoles: boolean;
  private readonly textures: { value: THREE.DataArrayTexture };
  /** Whether the graphics card has the textures. */
  private isUploaded = false;

  /** With `hasHoles`, alpha counts from a half, and below there are holes. */
  constructor(anisotropy: number, hasHoles = false) {
    this.hasHoles = hasHoles;
    this.depth.onBeforeCompile = shader => {
      shader.vertexShader = QUADS + shader.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = quadCorner();');
    };
    this.anisotropy = Math.min(8, anisotropy);
    this.textures = { value: this.createTexture(new Uint8Array(4).fill(255), 1) };
    // Buildings win where they are level with the ground.
    this.solid = this.createMaterial(hasHoles ? { polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -2 } : {});
    this.fluid = this.createMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: 0.72 });
  }

  /** Uses the given textures, `size` pixels a side. */
  setTextures(layers: TextureLayer[], size: number) {
    this.textures.value.dispose();
    this.textures.value = this.createTexture(packLayers(layers, size), size);
  }

  /**
   * Uses the given textures, most of which may have been there before: only those after the first `known` are new.
   * There is room for more, so that few have to go to the graphics card.
   */
  addTextures(layers: TextureLayer[], known: number, size: number) {
    const texture = this.textures.value;
    const { data, width, depth } = texture.image as { data: Uint8Array; width: number; depth: number };
    if (known === 0 || width !== size || layers.length > depth) {
      const room = Math.max(ROOM, 2 ** Math.ceil(Math.log2(layers.length)));
      const packed = new Uint8Array(room * size * size * 4);
      packed.set(packLayers(layers, size));
      texture.dispose();
      this.textures.value = this.createTexture(packed, size);
      return;
    }
    if (layers.length === known) return;
    data.set(packLayers(layers.slice(known), size), known * size * size * 4);
    // Until the first upload there is nothing to update: with single layers listed, only those would get there.
    if (this.isUploaded) for (let layer = known; layer < layers.length; layer += 1) texture.addLayerUpdate(layer);
    texture.needsUpdate = true;
  }

  dispose() {
    this.textures.value.dispose();
    this.depth.dispose();
    this.solid.dispose();
    this.fluid.dispose();
  }

  private createTexture(packed: Uint8Array<ArrayBuffer>, size: number): THREE.DataArrayTexture {
    const texture = new THREE.DataArrayTexture(packed, size, size, packed.length / (size * size * 4));
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = this.anisotropy;
    this.isUploaded = false;
    texture.onUpdate = () => { this.isUploaded = true; };
    texture.needsUpdate = true;
    return texture;
  }

  private createMaterial(parameters: THREE.MeshLambertMaterialParameters): THREE.MeshLambertMaterial {
    const material = new THREE.MeshLambertMaterial(parameters);
    // Both kinds have the same function, but not the same shader.
    material.customProgramCacheKey = () => `blocks ${this.hasHoles}`;
    material.onBeforeCompile = shader => {
      shader.uniforms.blockTextures = this.textures;
      // Texture coordinates come from the position: one repeat per block.
      shader.vertexShader = `${QUADS}
        varying vec2 vBlockUv;
        varying float vTextureLayer;
        varying vec3 vTint;
        ${shader.vertexShader}`
        .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = QUAD_NORMALS[int(quadColor.a + 0.5)];')
        .replace('#include <begin_vertex>', `vec3 transformed = quadCorner();
        vec3 blockPlace = transformed * vec3(modelMatrix[0][0], modelMatrix[1][1], modelMatrix[2][2]);
        vBlockUv = abs(objectNormal.y) > 0.5 ? blockPlace.xz : abs(objectNormal.x) > 0.5 ? vec2(blockPlace.z, -blockPlace.y) : vec2(blockPlace.x, -blockPlace.y);
        vTextureLayer = quadSize.y;
        vTint = quadColor.rgb / 255.0;`)
        // The same in all directions, rather than growing towards the edges of the screen.
        .replace('#include <fog_vertex>', '#ifdef USE_FOG\nvFogDepth = length(mvPosition.xyz);\n#endif');
      // The texture's alpha says how much of the biome tint applies.
      shader.fragmentShader = `uniform highp sampler2DArray blockTextures;
        varying vec2 vBlockUv;
        varying float vTextureLayer;
        varying vec3 vTint;
        ${shader.fragmentShader}`.replace(
        '#include <color_fragment>',
        `vec4 blockColor = texture(blockTextures, vec3(vBlockUv, floor(vTextureLayer + 0.5)));
        ${this.hasHoles ? 'if (blockColor.a < 0.25) discard;\nblockColor.a = clamp(blockColor.a * 2.0 - 1.0, 0.0, 1.0);' : ''}
        diffuseColor.rgb *= blockColor.rgb * mix(vec3(1.0), vTint, blockColor.a);`,
      );
    };
    return material;
  }
}
