import { IS_WEBSITE } from '../target.ts';

const REPOSITORY = 'https://github.com/kapperpro/seedvista';
// Next to the folder this code is in, whatever the address of the page looks like.
const LICENSES = '../licenses.txt';

const Link = ({ href, text }: { href: string; text: string }) => (
  <a className="underline hover:text-slate-200" href={href} target="_blank" rel="noreferrer">{text}</a>
);

export function About() {
  return (
    <div className="space-y-1.5 text-xs text-slate-400">
      <p>Not an official Minecraft product. Not approved by or associated with Mojang or Microsoft.</p>
      <p className="flex flex-wrap gap-x-3 gap-y-1">
        <Link href={REPOSITORY} text="Source code" />
        <Link href={`${REPOSITORY}/blob/main/LICENSE`} text="License" />
        {IS_WEBSITE && <Link href={new URL(/* @vite-ignore */ LICENSES, import.meta.url).href} text="Licenses of the libraries" />}
        {IS_WEBSITE && <Link href={`${REPOSITORY}/releases`} text="Windows app" />}
      </p>
    </div>
  );
}
