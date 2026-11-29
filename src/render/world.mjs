import { BLOCK_SIZE, Blocks } from "../world.mjs";

// Every material image is a 200x200 atlas of 10x10 px blocks (20 per side).
const TILE_PX = 10;
const TILES_PER_SIDE = 20;
const ATLAS_PX = TILE_PX * TILES_PER_SIDE;

// Block ids match `Blocks`; layer = id - 1 in the texture array.
const MATERIALS = {
    [Blocks.PLASMA]: "assets/materials/plasma.jpg",
    [Blocks.DIRT]: "assets/materials/dirt.jpg",
    [Blocks.STEEL]: "assets/materials/steel.jpg",
    [Blocks.WATER]: "assets/materials/water.png",
    [Blocks.LAVA]: "assets/materials/lava.jpg",
    [Blocks.GRASS]: "assets/materials/grass.jpg",
    [Blocks.ROCK]: "assets/materials/rock.jpg",
    [Blocks.ELECTRICITY]: "assets/materials/electricity.jpg",
};
const SKY_URL = "assets/materials/sky.jpg";
const LAYER_COUNT = Object.keys(Blocks).length;

const VERTEX_SHADER = `#version 300 es
in vec2 a_position;
void main() {
    gl_Position = vec4(a_position, 0.0, 1.0);
}`;

const FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;
precision highp sampler2DArray;

uniform vec2 u_resolution;   // drawing buffer size in screen pixels
uniform vec2 u_camera;       // camera centre in blocks
uniform float u_blockSize;   // screen pixels per block (BLOCK_SIZE * scale)
uniform vec2 u_worldSize;    // world size in blocks

uniform sampler2D u_world;        // R8: block id per block
uniform sampler2DArray u_materials;
uniform sampler2D u_sky;

out vec4 outColor;

void main() {
    // gl_FragCoord is bottom-left; the 2D canvas and world use top-left.
    vec2 frag = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y);
    vec2 fromCentre = frag - u_resolution * 0.5;

    // Everything is in block units: one block fills u_blockSize screen px.
    // Snap once in texture-pixel space and derive both the block and the
    // in-block texel from that single value. Deriving them from separately
    // rounded floats (fract(x) / floor(x - cell)) makes a value that landed
    // just below a boundary pick the previous block's last texture pixel —
    // a 1 px shift that flickers as the camera moves between positions.
    vec2 blockF = u_camera + fromCentre / u_blockSize;
    vec2 texel = floor(blockF * ${TILE_PX}.0 + 1e-3);
    vec2 localPx = mod(texel, ${TILE_PX}.0);

    // Sky blocks are half size. The parallax rate is tied to the world size so
    // that one full trip around the looping world shifts the sky by exactly
    // three atlas repeats. With an arbitrary rate the sky jumps when the
    // camera wraps from the last column back to the first.
    ivec2 skySize = textureSize(u_sky, 0);
    ivec2 skyGrid = skySize / ${TILE_PX};
    vec2 skyParallax = vec2(skyGrid) * 3.0 / u_worldSize;
    vec2 skyWorld = u_camera * skyParallax + fromCentre / (u_blockSize * 0.5);
    vec2 skyTexel = floor(skyWorld * ${TILE_PX}.0 + 1e-3);
    vec2 skyBlockF = floor(skyTexel / ${TILE_PX}.0);
    ivec2 skyTile = ivec2(mod(skyBlockF, vec2(skyGrid)));
    vec2 skyPx = vec2(skyTile * ${TILE_PX}) + mod(skyTexel, ${TILE_PX}.0) + 0.5;
    vec3 color = texture(u_sky, skyPx / vec2(skySize)).rgb;

    // The world loops: wrap block coordinates into the world texture.
    ivec2 block = ivec2(mod(floor(texel / ${TILE_PX}.0), vec2(u_worldSize)));
    // The world texture holds packed tile bytes; only the low nibble is the
    // material id. The upper bits are simulation state.
    int id = int(texelFetch(u_world, block, 0).r * 255.0 + 0.5) & 0x0f;
    if (id > 0) {
        // Pick the atlas tile at this block's position. A world filled with one
        // material then shows the original 200x200 texture repeated.
        ivec2 tile = ivec2(mod(vec2(block), ${TILES_PER_SIDE}.0));
        vec2 tilePx = vec2(tile * ${TILE_PX}) + localPx + 0.5;
        vec2 uv = tilePx / ${ATLAS_PX}.0;
        color = texture(u_materials, vec3(uv, float(id - 1))).rgb;
    }

    outColor = vec4(color, 1.0);
}`;

const states = new WeakMap();

function compileShader(gl, type, source) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
        const log = gl.getShaderInfoLog(shader);
        gl.deleteShader(shader);
        throw new Error(`World shader failed to compile: ${log}`);
    }
    return shader;
}

function createProgram(gl) {
    const vs = compileShader(gl, gl.VERTEX_SHADER, VERTEX_SHADER);
    const fs = compileShader(gl, gl.FRAGMENT_SHADER, FRAGMENT_SHADER);
    const program = gl.createProgram();
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
        throw new Error(`World program failed to link: ${gl.getProgramInfoLog(program)}`);
    }
    return program;
}

function loadImage(url) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error(`Failed to load ${url}`));
        image.src = url;
    });
}

function createState(gl) {
    const program = createProgram(gl);
    const vao = gl.createVertexArray();
    gl.bindVertexArray(vao);
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    // Two triangles making one full-screen square in clip space.
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
        -1, -1, 1, -1, -1, 1,
        -1, 1, 1, -1, 1, 1,
    ]), gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program, "a_position");
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

    const worldTex = gl.createTexture();
    const materialTex = gl.createTexture();
    const skyTex = gl.createTexture();
    // materialTex is a TEXTURE_2D_ARRAY; binding it to TEXTURE_2D here would
    // lock it to the wrong target and break every later array upload.
    for (const tex of [worldTex, skyTex]) {
        gl.bindTexture(gl.TEXTURE_2D, tex);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    }

    const state = {
        program, vao, worldTex, materialTex, skyTex,
        worldWidth: 0, worldHeight: 0,
        ready: false,
        uniforms: {
            resolution: gl.getUniformLocation(program, "u_resolution"),
            camera: gl.getUniformLocation(program, "u_camera"),
            blockSize: gl.getUniformLocation(program, "u_blockSize"),
            worldSize: gl.getUniformLocation(program, "u_worldSize"),
            world: gl.getUniformLocation(program, "u_world"),
            materials: gl.getUniformLocation(program, "u_materials"),
            sky: gl.getUniformLocation(program, "u_sky"),
        },
    };

    const ids = Array.from({ length: LAYER_COUNT }, (_, i) => i + 1);
    Promise.all([
        loadImage(SKY_URL),
        ...ids.map((id) => loadImage(MATERIALS[id])),
    ]).then(([skyImage, ...materialImages]) => {
        gl.bindTexture(gl.TEXTURE_2D_ARRAY, materialTex);
        gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, ATLAS_PX, ATLAS_PX, LAYER_COUNT);
        materialImages.forEach((image, i) => {
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, i, ATLAS_PX, ATLAS_PX, 1,
                gl.RGBA, gl.UNSIGNED_BYTE, image);
        });
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

        gl.bindTexture(gl.TEXTURE_2D, skyTex);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, skyImage);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        state.ready = true;
    }).catch((error) => console.error(error));

    states.set(gl, state);
    return state;
}

function uploadWorld(gl, state, world) {
    const { width, height, data } = world;
    gl.bindTexture(gl.TEXTURE_2D, state.worldTex);
    if (state.worldWidth === width && state.worldHeight === height) {
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RED, gl.UNSIGNED_BYTE, data);
    } else {
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, width, height, 0,
            gl.RED, gl.UNSIGNED_BYTE, data);
        state.worldWidth = width;
        state.worldHeight = height;
    }
}

/**
 * Draw the world into a WebGL2 canvas placed behind the 2D canvas.
 *
 * `cameraX` / `cameraY` are the camera centre in blocks; `scale` multiplies the
 * global BLOCK_SIZE to get the on-screen size of one block.
 */
export function renderWorld(gl, world, cameraX = 0, cameraY = 0, scale = 1) {
    if (!gl) return;
    const state = states.get(gl) || createState(gl);
    const width = gl.canvas.width;
    const height = gl.canvas.height;

    gl.viewport(0, 0, width, height);
    gl.clearColor(0.11, 0.12, 0.15, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    if (!state.ready) return;

    uploadWorld(gl, state, world);

    gl.useProgram(state.program);
    gl.uniform2f(state.uniforms.resolution, width, height);
    gl.uniform2f(state.uniforms.camera, cameraX, cameraY);
    gl.uniform1f(state.uniforms.blockSize, BLOCK_SIZE * Math.max(0.01, scale));
    gl.uniform2f(state.uniforms.worldSize, world.width, world.height);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, state.worldTex);
    gl.uniform1i(state.uniforms.world, 0);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D_ARRAY, state.materialTex);
    gl.uniform1i(state.uniforms.materials, 1);
    gl.activeTexture(gl.TEXTURE2);
    gl.bindTexture(gl.TEXTURE_2D, state.skyTex);
    gl.uniform1i(state.uniforms.sky, 2);

    gl.bindVertexArray(state.vao);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
    gl.bindVertexArray(null);
}
