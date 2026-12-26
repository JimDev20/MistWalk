// Small stand-ins for features missing from old Android WebViews (Chrome 74 to 97). Copied into index.html of the app.
(function () {
	function add(target, name, value) {
		if (!target[name])
			Object.defineProperty(target, name, { value: value, configurable: true, writable: true });
	}
	function at(index) {
		var i = Math.trunc(index) || 0;
		return this[i < 0 ? this.length + i : i];
	}
	add(Object, 'hasOwn', function (object, key) {
		return Object.prototype.hasOwnProperty.call(object, key);
	});
	add(Array.prototype, 'at', at);
	add(String.prototype, 'at', at);
	add(Object.getPrototypeOf(Int8Array.prototype), 'at', at);
	add(String.prototype, 'replaceAll', function (find, change) {
		if (find instanceof RegExp) return this.replace(find, change);
		var plain = String(find).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
		return this.replace(new RegExp(plain, 'g'), change);
	});
	add(Promise, 'allSettled', function (items) {
		return Promise.all(
			Array.from(items, function (item) {
				return Promise.resolve(item).then(
					function (value) {
						return { status: 'fulfilled', value: value };
					},
					function (reason) {
						return { status: 'rejected', reason: reason };
					}
				);
			})
		);
	});
	[Element.prototype, Document.prototype, DocumentFragment.prototype].forEach(function (proto) {
		add(proto, 'replaceChildren', function () {
			while (this.lastChild) this.removeChild(this.lastChild);
			this.append.apply(this, arguments);
		});
	});
})();
