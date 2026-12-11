/** Finds a Java installation that suits a Minecraft version. */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

function installations() {
  const { APPDATA = '', LOCALAPPDATA = '', ProgramFiles = '', JAVA_HOME } = process.env;
  const parents = [
    ...['Java', 'Eclipse Adoptium', 'Microsoft', 'Zulu', 'BellSoft', 'Amazon Corretto'].map(name => path.join(ProgramFiles, name)),
    path.join(APPDATA, 'ModrinthApp', 'meta', 'java_versions'),
    path.join(APPDATA, 'PrismLauncher', 'java'),
    path.join(APPDATA, '.minecraft', 'runtime'),
    path.join(LOCALAPPDATA, 'Packages', 'Microsoft.4297127D64EC6_8wekyb3d8bbwe', 'LocalCache', 'Local', 'runtime'),
    path.join(os.homedir(), 'curseforge', 'minecraft', 'Install', 'runtime'),
    '/usr/lib/jvm',
  ];
  const homes = JAVA_HOME ? [JAVA_HOME] : [];
  for (const parent of parents) {
    let names = [];
    try {
      names = fs.readdirSync(parent);
    } catch {
      continue;
    }
    // Minecraft's own launcher nests them further.
    for (const name of names) homes.push(path.join(parent, name), path.join(parent, name, 'windows-x64', name));
  }
  return homes.flatMap(home => {
    try {
      const major = Number(/JAVA_VERSION="(?:1\.)?(\d+)/.exec(fs.readFileSync(path.join(home, 'release'), 'utf8'))[1]);
      const java = path.join(home, 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
      return fs.existsSync(java) ? [{ java, major }] : [];
    } catch {
      return [];
    }
  });
}

export function findJava(version) {
  const needed = version.startsWith('1.') ? 21 : 25;
  const suitable = installations().filter(({ major }) => major >= needed).sort((a, b) => a.major - b.major);
  if (suitable.length === 0) {
    throw new Error(`Minecraft ${version} needs Java ${needed}, which was not found. Start that version once in your launcher, or install it from adoptium.net.`);
  }
  return suitable[0].java;
}
