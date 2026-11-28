function loadImg(src) {
    const img = new Image();
    img.src = `./assets/${src}`;
    return img;
}

function loadSeq(dir, count) {
    return Array.from({ length: count }, (_, i) => loadImg(`${dir}/${i + 1}.png`));
}

export const explosion = [
    loadImg("45.png"),
    loadImg("48.png"),
];
export const zap = loadImg("53_ZapBitmapData_ZapBitmapData.png");
export const face = loadImg("76.svg");
export const body = loadImg("104.svg");
// The five flame frames from the SWF's inner fire sprite (symbol 152).
export const fire = [
    loadImg("142.png"),
    loadImg("144.png"),
    loadImg("146.png"),
    loadImg("148.png"),
    loadImg("150.png"),
];
export const speech = loadImg("speech.png");

// Exported timeline frames of PlankStandGraphic / PlankWalkGraphic /
// PlankJumpGraphic from the original SWF (sprites 141, 129, 138).
export const plank = {
    stand: loadSeq("plank/stand", 1),
    walk: loadSeq("plank/walk", 17),
    jump: loadSeq("plank/jump", 16),
    // Pixel inside each frame that matches the character's (0, 0) point.
    origin: {
        stand: [61.75, 138.6],
        walk: [71.5, 142.47],
        jump: [78.25, 139.35],
    },
};

export const mat = {
    grass: loadImg("100_GrassBitmapData_GrassBitmapData.jpg"),
    sky: loadImg("88_SkyBitmapData_SkyBitmapData.jpg"),
    lava: loadImg("89_LavaBitmapData_LavaBitmapData.jpg"),
    plasma: loadImg("90_PlasmaBitmapData_PlasmaBitmapData.jpg"),
    dirt: loadImg("91_DirtBitmapData_DirtBitmapData.jpg"),
    water: loadImg("96_WaterBitmapData_WaterBitmapData.png"),
    electricity: loadImg("97_ElectricityBitmapData_ElectricityBitmapData.jpg"),
    steel: loadImg("98_SteelBitmapData_SteelBitmapData.jpg"),
    rock: loadImg("99_RockBitmapData_RockBitmapData.jpg"),
};
