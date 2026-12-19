import { Block, type World } from "../world.ts";

// Every material image is a 200x200 atlas of 10x10 px blocks (20 per side).
const TILE_PX = 10;
const TILES_PER_SIDE = 20;
const ATLAS_PX = TILE_PX * TILES_PER_SIDE;

// Block ids match `Blocks`; layer = id - 1 in the texture array.
const MATERIALS = {
	[Block.PLASMA]: "/assets/materials/plasma.jpg",
	[Block.DIRT]: "/assets/materials/dirt.jpg",
	[Block.STEEL]: "/assets/materials/steel.jpg",
	[Block.WATER]: "/assets/materials/water.png",
	[Block.LAVA]: "/assets/materials/lava.jpg",
	[Block.GRASS]: "/assets/materials/grass.jpg",
	[Block.ROCK]: "/assets/materials/rock.jpg",
	[Block.ELECTRICITY]: "/assets/materials/electricity.jpg",
};
const SKY_URL = "/assets/materials/sky.jpg";
const LAYER_COUNT = Object.keys(MATERIALS).length;

/** World data is uploaded to the GPU in rectangles this large, in blocks. */
export const WORLD_UPLOAD_CHUNK = { width: 256, height: 256 };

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
uniform ivec2 u_worldSize;   // world size in blocks

uniform sampler2D u_world;   // R8: block id per block
uniform sampler2DArray u_materials;
uniform sampler2D u_sky;

out vec4 outColor;

ivec2 imod(ivec2 a, int b) {
    return ivec2(
        (a.x % b + b) % b,
        (a.y % b + b) % b
    );
}

ivec2 imod(ivec2 a, ivec2 b) {
    return ivec2(
        (a.x % b.x + b.x) % b.x,
        (a.y % b.y + b.y) % b.y
    );
}

void main() {
    // gl_FragCoord is bottom-left; the 2D canvas and world use top-left.
    vec2 frag = vec2(gl_FragCoord.x, u_resolution.y - gl_FragCoord.y);
    vec2 fromCentre = frag - u_resolution * 0.5;

    vec2 blockF = u_camera + fromCentre / u_blockSize;
    vec2 texel = floor(blockF * ${TILE_PX}.0);

    vec2 skySize = vec2(textureSize(u_sky, 0));
    vec2 skyGridSize = skySize / ${TILE_PX}.0;
    vec2 skyParallax = skyGridSize * 3.0 / vec2(u_worldSize);
    vec2 skyWorld = u_camera * skyParallax + fromCentre / (u_blockSize * 0.5);
    vec3 color = texture(u_sky, skyWorld * ${TILE_PX}.0 / skySize).rgb;

    ivec2 block = imod(ivec2(floor(blockF)), u_worldSize);
    int id = int(texelFetch(u_world, block, 0).r * 255.0 + 0.5) & 0x0f;
    if (id > 0) {
        ivec2 tile = imod(block, ${TILES_PER_SIDE});
        vec2 tilePx = vec2(tile * ${TILE_PX}) + mod(blockF, 1.0) * ${TILE_PX}.0;
        color = texture(u_materials, vec3(tilePx / ${ATLAS_PX}.0, float(id - 1))).rgb;
    }

    outColor = vec4(color, 1.0);
}`;

interface RenderContext {
	program: WebGLProgram;
	vao: WebGLVertexArrayObject;
	worldTex: WebGLTexture;
	materialTex: WebGLTexture;
	skyTex: WebGLTexture;
	worldWidth: number;
	worldHeight: number;
	worldModified: number;
	uploadBuffer: Uint8Array;
	ready: boolean;
	uniforms: {
		resolution: WebGLUniformLocation | null;
		camera: WebGLUniformLocation | null;
		blockSize: WebGLUniformLocation | null;
		worldSize: WebGLUniformLocation | null;
		world: WebGLUniformLocation | null;
		materials: WebGLUniformLocation | null;
		sky: WebGLUniformLocation | null;
	};
}

const states: WeakMap<
	WebGL2RenderingContext,
	{ ready: false } | ({ ready: true } & RenderContext)
> = new WeakMap();

function compileShader(gl: WebGL2RenderingContext, type: number, source: string) {
	const shader = gl.createShader(type);
	if (!shader) {
		throw new Error(`Failed to create world shader`);
	}
	gl.shaderSource(shader, source);
	gl.compileShader(shader);
	if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
		const log = gl.getShaderInfoLog(shader);
		gl.deleteShader(shader);
		throw new Error(`World shader failed to compile: ${log}`);
	}
	return shader;
}

function createProgram(gl: WebGL2RenderingContext) {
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

function loadImage(url: string): Promise<HTMLImageElement> {
	return new Promise((resolve, reject) => {
		const image = new Image();
		image.onload = () => resolve(image);
		image.onerror = () => reject(new Error(`Failed to load ${url}`));
		image.src = url;
	});
}

function createState(gl: WebGL2RenderingContext) {
	states.set(gl, { ready: false });
	const program = createProgram(gl);
	const vao = gl.createVertexArray();
	gl.bindVertexArray(vao);
	const buffer = gl.createBuffer();
	gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
	// Two triangles making one full-screen square in clip space.
	gl.bufferData(
		gl.ARRAY_BUFFER,
		new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]),
		gl.STATIC_DRAW,
	);
	const position = gl.getAttribLocation(program, "a_position");
	gl.enableVertexAttribArray(position);
	gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0);
	gl.bindVertexArray(null);

	gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
	gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);

	const worldTex = gl.createTexture();
	const materialTex = gl.createTexture();
	const skyTex = gl.createTexture();

	gl.bindTexture(gl.TEXTURE_2D, worldTex);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);

	const state: RenderContext = {
		program,
		vao,
		worldTex,
		materialTex,
		skyTex,
		worldWidth: 0,
		worldHeight: 0,
		worldModified: NaN,
		uploadBuffer: new Uint8Array(0),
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

	const ids = Array.from({ length: LAYER_COUNT }, (_, i) => i + 1) as Exclude<Block, Block.AIR>[];
	Promise.all([loadImage(SKY_URL), ...ids.map((id) => loadImage(MATERIALS[id]))])
		.then(([skyImage, ...materialImages]) => {
			gl.bindTexture(gl.TEXTURE_2D_ARRAY, materialTex);
			gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.RGBA8, ATLAS_PX, ATLAS_PX, LAYER_COUNT);
			materialImages.forEach((image, i) => {
				gl.texSubImage3D(
					gl.TEXTURE_2D_ARRAY,
					0,
					0,
					0,
					i,
					ATLAS_PX,
					ATLAS_PX,
					1,
					gl.RGBA,
					gl.UNSIGNED_BYTE,
					image,
				);
			});
			gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.REPEAT);
			gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.REPEAT);

			gl.bindTexture(gl.TEXTURE_2D, skyTex);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, skyImage);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.REPEAT);
			gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
			state.ready = true;
		})
		.catch((error) => console.error(error));

	states.set(gl, state);
	return state;
}

function uploadWorld(gl: WebGL2RenderingContext, state: RenderContext, world: World) {
	const { width, height, data } = world;
	gl.bindTexture(gl.TEXTURE_2D, state.worldTex);

	// Allocate (or reallocate) the texture once, then fill it a rectangle at a
	// time so a large world never needs one huge contiguous upload. Uploading
	// zeroes first marks the texture as initialized, so the driver doesn't
	// have to lazily clear it on the first partial upload.
	const resized = state.worldWidth !== width || state.worldHeight !== height;
	if (resized) {
		gl.texImage2D(
			gl.TEXTURE_2D,
			0,
			gl.R8,
			width,
			height,
			0,
			gl.RED,
			gl.UNSIGNED_BYTE,
			new Uint8Array(width * height),
		);
		state.worldWidth = width;
		state.worldHeight = height;
	} else if (world.modified === state.worldModified) {
		return;
	}

	const chunkWidth = Math.min(WORLD_UPLOAD_CHUNK.width, width);
	const chunkHeight = Math.min(WORLD_UPLOAD_CHUNK.height, height);
	const needed = chunkWidth * chunkHeight;
	if (state.uploadBuffer.length < needed) state.uploadBuffer = new Uint8Array(needed);
	const buffer = state.uploadBuffer;

	for (let cy = 0; cy < height; cy += chunkHeight) {
		const h = Math.min(chunkHeight, height - cy);
		for (let cx = 0; cx < width; cx += chunkWidth) {
			const w = Math.min(chunkWidth, width - cx);
			// World rows are `width` bytes apart; WebGL expects the chunk's rows
			// packed tightly, so stage each row before uploading the rectangle.
			for (let y = 0; y < h; ++y) {
				const from = (cy + y) * width + cx;
				buffer.set(data.subarray(from, from + w), y * w);
			}
			gl.texSubImage2D(
				gl.TEXTURE_2D,
				0,
				cx,
				cy,
				w,
				h,
				gl.RED,
				gl.UNSIGNED_BYTE,
				buffer.subarray(0, w * h),
			);
		}
	}

	state.worldModified = world.modified;
}

function splitViewport(
	width: number,
	height: number,
	[splitWidth, splitHeight]: [number, number],
	cb: (x: number, y: number, w: number, h: number) => void,
) {
	let i = 0;
	for (let y = 0; y < height; y += splitHeight) {
		for (let x = 0; x < width; x += splitWidth) {
			if (++i > 8) return; // Unbounded rendering can crash GPUs
			cb(x, y, Math.min(width, x + splitWidth), Math.min(height, x + splitHeight));
		}
	}
}

/**
 * Draw the world into a WebGL2 canvas placed behind the 2D canvas.
 *
 * `cameraX` / `cameraY` are the camera centre in blocks; `scale` multiplies the
 * global BLOCK_SIZE to get the on-screen size of one block.
 */
export function renderWorld(
	gl: WebGL2RenderingContext,
	world: World,
	cameraX: number,
	cameraY: number,
	blockSize: number,
) {
	if (!gl) return;
	const state = states.get(gl) || createState(gl);
	if (!state.ready) {
		gl.clearColor(0.5, 0.5, 0.5, 1);
		gl.clear(gl.COLOR_BUFFER_BIT);
		return;
	}

	const width = gl.canvas.width;
	const height = gl.canvas.height;
	const maxViewportDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) || [width, height];

	uploadWorld(gl, state, world);

	gl.useProgram(state.program);
	gl.uniform2f(state.uniforms.resolution, width, height);
	gl.uniform2f(state.uniforms.camera, cameraX, cameraY);
	gl.uniform1f(state.uniforms.blockSize, blockSize);
	gl.uniform2i(state.uniforms.worldSize, world.width, world.height);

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
	splitViewport(width, height, maxViewportDims, (x, y, w, h) => {
		gl.viewport(x, y, w, h);
		gl.drawArrays(gl.TRIANGLES, 0, 6);
	});
	gl.bindVertexArray(null);
}
