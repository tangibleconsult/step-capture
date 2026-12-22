// Rule-based step titles, used before (or instead of) AI-written ones.

function quote(s) {
  return s ? `"${s}"` : '';
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url || ''; }
}

export function targetName(t) {
  if (!t) return 'the page';
  const label = t.label ? quote(t.label) : '';
  const role = t.role && !['field'].includes(t.role) ? t.role : (t.role === 'field' ? 'field' : '');
  if (label && role) return `the ${label} ${role}`;
  if (label) return label;
  if (role) return `the ${role}`;
  return `the ${t.tag || 'element'}`;
}

export function defaultTitle(step) {
  const t = step.target;
  switch (step.kind) {
    case 'navigate':
      return `Go to ${hostOf(step.url)}${step.pageTitle ? ` (${step.pageTitle})` : ''}`;
    case 'click':
      if (t?.role === 'checkbox') return `Check ${targetName(t)}`;
      return `Click ${targetName(t)}`;
    case 'type': {
      const where = targetName(t);
      const enter = step.pressEnter ? ' and press Enter' : '';
      if (step.sensitive) return `Enter your ${t?.label ? t.label.toLowerCase() : 'value'} in ${where}${enter}`;
      return `Type ${quote(step.value)} in ${where}${enter}`;
    }
    case 'select':
      return `Select ${quote(step.value)} from ${targetName(t)}`;
    case 'key':
      return `Press ${step.key || 'Enter'}`;
    case 'note':
      return 'New step';
    default:
      return 'Step';
  }
}

export { hostOf };
