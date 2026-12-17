// Tiny DOM helper: el('div', { class: 'x' }, child, 'text', ...)

export function el(tag, attrs = {}, ...children) {
	const node = document.createElement(tag);
	for (const [key, value] of Object.entries(attrs ?? {})) {
		if (value === null || value === undefined || value === false) {
			continue;
		}
		if (key.startsWith('on')) {
			node.addEventListener(key.slice(2), value);
		} else if (key === 'class') {
			node.className = value;
		} else {
			node.setAttribute(key, value === true ? '' : value);
		}
	}
	for (const child of children.flat()) {
		if (child === null || child === undefined || child === false) {
			continue;
		}
		node.append(child instanceof Node ? child : String(child));
	}
	return node;
}

export function $(id) {
	return document.getElementById(id);
}
