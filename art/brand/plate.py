"""Vibration modes of thin plates with free edges: where sand settles on a struck plate.

Kirchhoff plate theory, Poisson ratio 0.3. A round plate has a closed form (Bessel functions);
a square one with free edges has none, so it is solved the way Ritz did in 1909, by minimising
the bending energy over a product of Legendre polynomials.
"""
import numpy as np
from numpy.polynomial import legendre as L
from scipy.linalg import eigh
from scipy.optimize import brentq
from scipy.special import iv, ivp, jv, jvp

NU = 0.3


def square_modes(count=24, order=16):
    """[(eigenvalue, f(x, y))] for the square [-1, 1]^2, rigid motions left out, max |f| = 1."""
    q, w = L.leggauss(order + 4)
    P = np.array([L.legval(q, np.eye(order)[i]) for i in range(order)])
    D = np.array([L.legval(q, L.legder(np.eye(order)[i])) if i else 0 * q for i in range(order)])
    DD = np.array([L.legval(q, L.legder(np.eye(order)[i], 2)) if i > 1 else 0 * q for i in range(order)])
    ip = lambda a, b: (a * w) @ b.T
    m, k2, d1, x02 = ip(P, P), ip(DD, DD), ip(D, D), ip(P, DD)
    M = np.kron(m, m)
    K = (np.kron(k2, m) + np.kron(m, k2) + NU * (np.kron(x02, x02.T) + np.kron(x02.T, x02))
         + 2 * (1 - NU) * np.kron(d1, d1))
    val, vec = eigh(K, M)
    out = []
    for i in range(3, 3 + count):
        c = vec[:, i].reshape(order, order)
        g = np.linspace(-1, 1, 101)
        c = c / np.abs(L.leggrid2d(g, g, c)).max()
        out.append((val[i], lambda x, y, c=c: L.legval2d(x, y, c)))
    return out


def disc_mode(n, s):
    """Free disc, radius 1: n nodal diameters and s nodal circles."""
    def edge(k):
        # Bending moment and Kelvin-Kirchhoff shear at r = 1 for J_n(kr) and I_n(kr)
        rows = []
        for f, fp, sign in ((jv, jvp, -1), (iv, ivp, 1)):
            F, F1 = f(n, k), k * fp(n, k)
            lap = sign * k * k          # the Laplacian of each part is itself times this
            rows.append((lap * F - (1 - NU) * (F1 - n * n * F),
                         lap * F1 + (1 - NU) * n * n * (F - F1)))
        return rows

    def det(k):
        a, b = edge(k)
        return (a[0] * b[1] - a[1] * b[0]) / iv(n, k) / k**4

    ks = np.linspace(0.6, 30, 6000)
    ds = np.array([det(k) for k in ks])
    roots = [brentq(det, ks[i], ks[i + 1]) for i in range(len(ks) - 1) if ds[i] * ds[i + 1] < 0]
    # The gravest root has no nodal circle when n >= 2, and one when n is 0 or 1
    k = roots[s if n >= 2 else s - 1]
    a, b = edge(k)
    c = -a[0] / b[0]
    r = np.linspace(0, 1, 400)
    scale = np.abs(jv(n, k * r) + c * iv(n, k * r)).max()

    def f(x, y):
        rr = np.hypot(x, y)
        return (jv(n, k * rr) + c * iv(n, k * rr)) * np.cos(n * np.arctan2(x, y)) / scale

    return k * k, f
