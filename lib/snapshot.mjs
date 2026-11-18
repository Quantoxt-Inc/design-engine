// DOMSnapshot computed-styles list. Single source of truth per 02-tokens.md.
// Add to it whenever a token/graphics/motion module reads a new property.
export const SNAPSHOT_STYLES = [
  // colour
  'color', 'background-color', 'border-top-color', 'border-right-color',
  'border-bottom-color', 'border-left-color', 'outline-color', 'fill', 'stroke',
  'text-decoration-color', 'caret-color', 'accent-color',
  // type
  'font-family', 'font-size', 'font-weight', 'font-style', 'line-height',
  'letter-spacing', 'text-transform', 'font-feature-settings',
  'font-variation-settings', 'text-align', 'text-decoration-line',
  // box
  'display', 'position', 'visibility', 'opacity', 'z-index', 'overflow',
  'width', 'height', 'max-width',
  'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
  'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
  'gap', 'row-gap', 'column-gap', 'grid-template-columns',
  'flex-direction', 'flex-wrap', 'justify-content', 'align-items',
  // shape
  'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
  'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
  'border-top-left-radius', 'border-top-right-radius',
  'border-bottom-right-radius', 'border-bottom-left-radius',
  'outline-width', 'outline-style', 'outline-offset',
  'box-shadow', 'text-shadow',
  // effects
  'filter', 'backdrop-filter', 'mix-blend-mode', 'background-image',
  'background-size', 'background-blend-mode', 'mask-image', 'clip-path', 'object-fit',
  // motion
  'transform', 'transition-property', 'transition-duration',
  'transition-timing-function', 'transition-delay',
  'animation-name', 'animation-duration', 'animation-timing-function',
  'animation-delay', 'animation-iteration-count', 'animation-timeline', 'will-change',
];
