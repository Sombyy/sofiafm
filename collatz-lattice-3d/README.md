# Collatz step lattice in 3D

A rotatable 3D graph of the Collatz step lattice: every square holds the numbers that reach 1 in exactly e halvings (÷2) and o "×3 then +1" steps, raised by how many numbers it holds.

- Exact counts for rows 0–116 (exhaustive inverse-tree enumeration plus residue classes mod 3^k).
- Rows 117–3000 from the k_x residue model (remainders mod 3^8 exact, next ternary digit uniform), pinned to the exact counts at row 116.
- Tabs: Exact, Smooth, Infinite row (k_x formula limit) and Predicted ∞ (extrapolated from the data's own trend).

Static site: `index.html`, `app.js`, and `parts/p0.bin … p8.bin` (one gzip stream split into parts; the page joins and unpacks them in the browser).
