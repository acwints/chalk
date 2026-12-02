const { mkdir, mkdtemp, open, readdir, rename, stat } = require('node:fs/promises');
const { join } = require('node:path');

const videoNames = ['recording.mp4', 'recording.webm'];
const audioNames = ['microphone.m4a', 'microphone.webm'];

async function createRecording(root, { video, audio }) {
  if (!videoNames.includes(video) || (audio !== null && !audioNames.includes(audio))) {
    throw new Error('Unsupported recording format.');
  }

  await mkdir(root, { recursive: true });
  const timestamp = new Date().toISOString().replaceAll(':', '-');
  const folder = await mkdtemp(join(root, timestamp + '-'));
  const tracks = new Map();
  try {
    for (const [kind, name] of [['video', video], ['audio', audio]]) {
      if (!name) continue;
      const path = join(folder, name);
      const temporary = path + '.partial';
      tracks.set(kind, { path, temporary, file: await open(temporary, 'ax'), bytes: 0 });
    }
  } catch (error) {
    await Promise.allSettled([...tracks.values()].map(track => track.file.close()));
    throw error;
  }

  let done;
  return {
    folder,
    async append(kind, data) {
      const track = tracks.get(kind);
      if (done || !track || !(data instanceof Uint8Array) || data.length > 64 * 1024 ** 2) {
        throw new Error('Invalid recording data.');
      }
      await track.file.writeFile(data);
      track.bytes += data.length;
    },
    close(save) {
      done ??= (async () => {
        const closed = await Promise.allSettled([...tracks.values()].map(track => track.file.close()));
        const failed = closed.find(result => result.status === 'rejected');
        if (failed) throw failed.reason;
        if (!save) return null;
        const output = { video: null, audio: null };
        for (const [kind, track] of tracks) {
          if (!track.bytes) continue;
          await rename(track.temporary, track.path);
          output[kind] = track.path;
        }
        if (!output.video) throw new Error('The screen recorder produced no video.');
        return output;
      })();
      return done;
    },
  };
}

async function savedRecording(root) {
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }

  async function findFile(folder, names) {
    for (const name of names) {
      const path = join(folder, name);
      try {
        const info = await stat(path);
        if (info.isFile() && info.size > 0) return path;
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return null;
  }

  const folders = entries.filter(entry => entry.isDirectory()).map(entry => entry.name).sort().reverse();
  for (const name of folders) {
    const folder = join(root, name);
    const video = await findFile(folder, videoNames);
    if (video) return { video, audio: await findFile(folder, audioNames) };
  }
  return null;
}

module.exports = { createRecording, savedRecording };
