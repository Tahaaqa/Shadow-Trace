import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { ICONS, IconName, IconNode } from './icons';

/**
 * Inline SVG icon (Lucide, ISC). Decorative by default (aria-hidden); every use sits next to visible
 * text, so status is never conveyed by the icon or its color alone.
 */
@Component({
  selector: 'app-icon',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      [attr.width]="size()" [attr.height]="size()" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
      aria-hidden="true" focusable="false">
      @for (n of nodes(); track $index) {
        @switch (n.tag) {
          @case ('path') { <svg:path [attr.d]="n.attrs['d']" /> }
          @case ('circle') { <svg:circle [attr.cx]="n.attrs['cx']" [attr.cy]="n.attrs['cy']" [attr.r]="n.attrs['r']" /> }
          @case ('rect') {
            <svg:rect [attr.x]="n.attrs['x']" [attr.y]="n.attrs['y']" [attr.width]="n.attrs['width']" [attr.height]="n.attrs['height']"
              [attr.rx]="n.attrs['rx']" [attr.ry]="n.attrs['ry']" />
          }
          @case ('line') { <svg:line [attr.x1]="n.attrs['x1']" [attr.y1]="n.attrs['y1']" [attr.x2]="n.attrs['x2']" [attr.y2]="n.attrs['y2']" /> }
        }
      }
    </svg>
  `,
  styles: [`:host { display:inline-flex; vertical-align:middle; line-height:0; } svg { flex:none; }`],
})
export class IconComponent {
  readonly name = input.required<IconName>();
  readonly size = input<number>(18);
  readonly nodes = computed<readonly IconNode[]>(() => ICONS[this.name()] ?? []);
}

/** Standalone SVG markup for one icon (used only as a cytoscape data URI, never inserted into the DOM). */
export const iconSvg = (name: IconName, color: string): string => {
  const esc = (v: string) => v.replace(/[&"<>]/g, '');
  const body = (ICONS[name] as readonly IconNode[])
    .map((n) => `<${n.tag} ${Object.entries(n.attrs).map(([k, v]) => `${esc(k)}="${esc(v)}"`).join(' ')}/>`)
    .join('');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="${esc(color)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
};

export const iconDataUri = (name: IconName, color: string): string =>
  `data:image/svg+xml;utf8,${encodeURIComponent(iconSvg(name, color))}`;
