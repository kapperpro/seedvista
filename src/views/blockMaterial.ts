import * as THREE from 'three';
import { packLayers, type TextureLayer } from '../assets/blocks.ts';

/** Every instance is a quad, see QuadData. The vertices only tell which corner they are. */
const QUADS = `attribute vec4 quadPlace;
  attribute vec2 quadSize;
  attribute vec4 quadColor;
  // Bits: which corners of quads facing up, down, west, east, north and south are at the far end.
  const int QUAD_U[6] = int[6](12, 12, 6, 9, 9, 6);
  const int QUAD_V[6] = int[6](6, 9, 12, 12, 12, 12);
  const vec3 QUAD_NORMALS[6] = vec3[6](vec3(0., 1., 0.), vec3(0., -1., 0.), vec3(-1., 0., 0.), vec3(1., 0., 0.), vec3(0., 0., -1.), vec3(0., 0., 1.));
  vec3 quadCorner() {
    int face = int(quadColor.a + 0.5);
    int corner = int(position.x + 0.5);
    float u = float((QUAD_U[face] >> corner) & 1) * quadPlace.w;
    float v = float((QUAD_V[face] >> corner) & 1) * quadSize.x;
    return quadPlace.xyz + (face < 2 ? vec3(u, 0., v) : face < 4 ? vec3(0., v, u) : vec3(u, v, 0.));
  }
  `;

/** Materials for solid blocks and fluids, which share one texture array holding a layer per block face. */
export class BlockMaterials {
  readonly solid: THREE.MeshLambertMaterial;
  readonly fluid: THREE.MeshLambertMaterial;
  /** For shadows. */
  readonly depth = new THREE.MeshDepthMaterial();
  private readonly anisotropy: number;
  private readonly textures: { value: THREE.DataArrayTexture };

  constructor(anisotropy: number) {
    this.depth.onBeforeCompile = shader => {
      shader.vertexShader = QUADS + shader.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = quadCorner();');
    };
    this.anisotropy = Math.min(8, anisotropy);
    this.textures = { value: this.createTexture([{ size: 1, data: new Uint8ClampedArray(4).fill(255) }], 1) };
    this.solid = this.createMaterial({});
    this.fluid = this.createMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, opacity: 0.72 });
  }

  /** Uses the given textures, `size` pixels a side. */
  setTextures(layers: TextureLayer[], size: number) {
    this.textures.value.dispose();
    this.textures.value = this.createTexture(layers, size);
  }

  dispose() {
    this.textures.value.dispose();
    this.depth.dispose();
    this.solid.dispose();
    this.fluid.dispose();
  }

  private createTexture(layers: TextureLayer[], size: number): THREE.DataArrayTexture {
    const texture = new THREE.DataArrayTexture(packLayers(layers, size), size, size, layers.length);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.magFilter = THREE.NearestFilter;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
    texture.generateMipmaps = true;
    texture.anisotropy = this.anisotropy;
    texture.needsUpdate = true;
    return texture;
  }

  private createMaterial(parameters: THREE.MeshLambertMaterialParameters): THREE.MeshLambertMaterial {
    const material = new THREE.MeshLambertMaterial(parameters);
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
        vec3 blockPlace = transformed * vec3(modelMatrix[0][0], 1.0, modelMatrix[2][2]);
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
        diffuseColor.rgb *= blockColor.rgb * mix(vec3(1.0), vTint, blockColor.a);`,
      );
    };
    return material;
  }
}
