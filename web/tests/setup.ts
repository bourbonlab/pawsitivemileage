import '@testing-library/jest-dom/vitest';

// jsdom has no layout; Radix (switch, select) measures with these
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
Element.prototype.scrollIntoView ??= () => {};
