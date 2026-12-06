import { createDecipheriv } from 'node:crypto';
import { open, readFile, unlink } from 'node:fs/promises';
import { extname, resolve } from 'node:path';
import { NodeIO } from '@gltf-transform/core';
import { EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization } from '@gltf-transform/extensions';
import { MeshoptDecoder } from 'meshoptimizer';

const MESHY_HEADER = 32;
const ENCRYPTED_PREFIX = 8192;
const GCM_TAG = 16;
const STL_HEADER = 84;
const STL_FACET = 50;

function unwrapMeshy(file) {
    const tagOffset = MESHY_HEADER + ENCRYPTED_PREFIX;
    const bodyOffset = tagOffset + GCM_TAG;
    if (file.length < bodyOffset || file.toString('utf8', 0, 8) !== 'MESHY.AI') {
        throw new Error('File .meshy non valido o troncato.');
    }
    if (file.readUInt16LE(8) !== 1) {
        throw new Error('Versione .meshy non supportata. Il decoder legge la versione 1.');
    }

    // Layout e chiave documentati da https://github.com/Amal-David/meshy2glb/blob/main/NOTES.md
    const key = Buffer.from('JSON{"accessors":[{"bufferView":');
    const cipher = createDecipheriv('aes-256-gcm', key, file.subarray(10, 22));
    cipher.setAuthTag(file.subarray(tagOffset, bodyOffset));
    const prefix = cipher.update(file.subarray(MESHY_HEADER, tagOffset));
    try {
        cipher.final();
    } catch {
        throw new Error('Intestazione .meshy danneggiata o illeggibile.');
    }

    const glb = Buffer.concat([prefix, file.subarray(bodyOffset)]);
    if (glb.toString('utf8', 0, 4) !== 'glTF' || glb.readUInt32LE(4) !== 2 ||
        glb.readUInt32LE(8) !== glb.length) {
        throw new Error('Il contenuto GLB è troncato o non valido.');
    }
    return glb;
}

function collectGeometry(root) {
    const scene = root.getDefaultScene() ?? root.listScenes()[0];
    if (!scene) throw new Error('Il modello non contiene una scena.');

    const geometry = [];
    scene.traverse((node) => {
        const mesh = node.getMesh();
        if (!mesh) return;
        if (node.getSkin()) throw new Error('Il decoder supporta soltanto mesh statiche.');

        const m = node.getWorldMatrix();
        const determinant = m[0] * (m[5] * m[10] - m[6] * m[9])
            - m[4] * (m[1] * m[10] - m[2] * m[9])
            + m[8] * (m[1] * m[6] - m[2] * m[5]);

        for (const primitive of mesh.listPrimitives()) {
            const position = primitive.getAttribute('POSITION');
            if (primitive.getMode() !== 4 || position?.getType() !== 'VEC3' ||
                primitive.listTargets().length) {
                throw new Error('Il decoder supporta soltanto mesh statiche con facce triangolari.');
            }
            const vertexCount = position.getCount();
            const indices = primitive.getIndices()?.getArray();
            const indexCount = indices?.length ?? vertexCount;
            if (indexCount % 3 !== 0) throw new Error('Numero di indici non valido.');

            const vertices = new Float32Array(vertexCount * 3);
            const element = [0, 0, 0];
            for (let i = 0, offset = 0; i < vertexCount; i++, offset += 3) {
                const [x, y, z] = position.getElement(i, element);
                // Converte i metri glTF in millimetri e ruota da Y-up a Z-up.
                vertices[offset] = 1000 * (m[0] * x + m[4] * y + m[8] * z + m[12]);
                vertices[offset + 1] = -1000 * (m[2] * x + m[6] * y + m[10] * z + m[14]);
                vertices[offset + 2] = 1000 * (m[1] * x + m[5] * y + m[9] * z + m[13]);
            }
            if (!vertices.every(Number.isFinite)) throw new Error('Coordinate dei vertici non valide.');
            geometry.push({ vertices, indices, indexCount, vertexCount, mirrored: determinant < 0 });
        }
    });
    return geometry;
}

function encodeStl(geometry) {
    const count = geometry.reduce((sum, mesh) => sum + mesh.indexCount / 3, 0);
    if (!count || count > 0xffffffff) throw new Error('Numero di triangoli STL non valido.');

    const stl = Buffer.alloc(STL_HEADER + STL_FACET * count);
    stl.write('Meshy to STL (mm, Z-up)');
    stl.writeUInt32LE(count, 80);

    let offset = STL_HEADER;
    for (const { vertices, indices, indexCount, vertexCount, mirrored } of geometry) {
        for (let i = 0; i < indexCount; i += 3) {
            const a = indices?.[i] ?? i;
            const next = i + (mirrored ? 2 : 1);
            const last = i + (mirrored ? 1 : 2);
            const b = indices?.[next] ?? next;
            const c = indices?.[last] ?? last;
            if (![a, b, c].every((index) => Number.isInteger(index) && index >= 0 && index < vertexCount)) {
                throw new Error('Indice di vertice fuori intervallo.');
            }

            const [ax, ay, az] = vertices.subarray(3 * a, 3 * a + 3);
            const [bx, by, bz] = vertices.subarray(3 * b, 3 * b + 3);
            const [cx, cy, cz] = vertices.subarray(3 * c, 3 * c + 3);
            const ux = bx - ax, uy = by - ay, uz = bz - az;
            const vx = cx - ax, vy = cy - ay, vz = cz - az;
            const nx = uy * vz - uz * vy;
            const ny = uz * vx - ux * vz;
            const nz = ux * vy - uy * vx;
            const length = Math.hypot(nx, ny, nz) || 1;
            const values = [nx / length, ny / length, nz / length, ax, ay, az, bx, by, bz, cx, cy, cz];
            for (const value of values) offset = stl.writeFloatLE(value, offset);
            offset += 2; // Il campo attributi STL resta a zero.
        }
    }
    return stl;
}

async function main() {
    const [source, destination, ...extra] = process.argv.slice(2);
    if (!source || extra.length || extname(source).toLowerCase() !== '.meshy' ||
        (destination && extname(destination).toLowerCase() !== '.stl')) {
        throw new Error('Uso: node decoder.mjs <file.meshy> [file.stl]');
    }
    const output = resolve(destination ?? source.slice(0, -6) + '.stl');
    const glb = unwrapMeshy(await readFile(source));
    await MeshoptDecoder.ready;
    const io = new NodeIO()
        .registerExtensions([EXTMeshoptCompression, EXTTextureWebP, KHRMeshQuantization])
        .registerDependencies({ 'meshopt.decoder': MeshoptDecoder });
    const document = await io.readBinary(glb);
    const stl = encodeStl(collectGeometry(document.getRoot()));

    const handle = await open(output, 'wx').catch((error) => {
        if (error.code === 'EEXIST') throw new Error(`Il file esiste già: ${output}`);
        throw error;
    });
    try {
        try {
            await handle.writeFile(stl);
        } finally {
            await handle.close();
        }
    } catch (error) {
        await unlink(output);
        throw error;
    }
    console.log(`Scritto ${output} (${stl.readUInt32LE(80)} triangoli)`);
}

main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});
