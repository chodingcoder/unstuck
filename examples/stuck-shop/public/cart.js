// Fills the cart table from the shop API.
const money = (n) => `$${n.toFixed(2)}`;

const response = await fetch('/api/cart');
const cart = await response.json();

const rows = cart.items.map(
  (item) => `<tr><td>${item.name}</td><td>${money(item.price)}</td><td>${item.count}</td><td>${money(item.price * item.count)}</td></tr>`,
);

document.getElementById('rows').innerHTML = rows.join('');
document.getElementById('total').textContent = money(cart.total);
