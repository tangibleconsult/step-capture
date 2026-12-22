// Compiles the Windows UI helper into desktop/native/bin/ with the C# compiler that ships with Windows.
import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

const here = import.meta.dirname;
const bin = path.join(here, 'bin');
mkdirSync(bin, { recursive: true });

if (process.platform === 'win32') {
  const fw = path.join(process.env.WINDIR, 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const refs = ['WPF\\UIAutomationClient.dll', 'WPF\\UIAutomationTypes.dll', 'WPF\\WindowsBase.dll', 'System.Web.Extensions.dll'];
  execFileSync(path.join(fw, 'csc.exe'), ['/nologo', '/optimize', '/target:exe', '/platform:anycpu',
    `/out:${path.join(bin, 'ui-helper.exe')}`, ...refs.map((r) => `/r:${path.join(fw, r)}`), path.join(here, 'UiaHelper.cs')], { stdio: 'inherit' });
} else {
  console.log('Not on Windows: skipping the UI helper, so steps are recorded without control names.');
}
