# MagnetsAndMeshes

A browser-based 3D physics workbench for experimenting with rigid bodies, permanent magnets, soft bodies, springs, electric charge and imported meshes.

## Run

Open the GitHub Pages deployment, or serve the repository root with any static web server:

\`\`\`sh
python3 -m http.server 8000
\`\`\`

Then open \`http://localhost:8000\`.

There is no build step. The browser loads Three.js and Rapier from jsDelivr. Use a modern browser with WebAssembly and WebGL support.

## GitHub Pages

The site source is on the `site` branch. In the repository, open **Settings → Pages**, choose **Deploy from a branch**, then choose `site` and `/(root)`. GitHub Pages will publish the browser app at `https://zakii360.github.io/MagnetsAndMeshes/`.

## Physics in this build

- **Rigid bodies:** Rapier 3D handles mass, inertia, gravity, contacts, friction, restitution, sleeping and momentum using a fixed simulation timestep.
- **Permanent magnets:** rectangular magnets carry a uniform magnetization. Their two end faces are represented by Gaussian-quadrature samples of the bound magnetic surface-pole density, \`sigma_m = M dot n\`, where \`M = Br / mu0\`. Pairwise magnetic Coulomb interactions are summed to obtain equal-and-opposite forces and the corresponding torques about each body's center of mass. This is a finite-face numerical integration, not a point-dipole shortcut.
- **Magnetic materials:** the steel-body mode estimates attraction from the gradient of magnetic-field energy. Its susceptibility and saturation behavior are effective material parameters, not a full nonlinear B-H curve. Dynamic steel bodies and magnets receive reciprocal forces; magnet reaction torque is estimated from the change in interaction energy as the pole faces rotate.
- **Electric charge:** point charges interact through Coulomb's law. Charges are attached to moving rigid bodies, so forces change their momentum.
- **Springs:** Hooke-law restoring forces and axial damping connect selected bodies.
- **Soft bodies:** a tetrahedral particle lattice uses XPBD distance and volume constraints, with velocity reconstruction and floor contact. Soft-body collision against other objects, self-collision and tearing are not implemented yet. This is a real-time deformable-mesh approximation, not a general-purpose finite-element solver.
- **Imported meshes:** OBJ, STL and GLB models can be displayed and given a convex-hull rigid collider. Dynamic concave-mesh contact is intentionally not presented as exact.

## Model limits

This is an educational, interactive engineering sandbox, not a calibrated magnet design tool or a substitute for finite-element analysis. Magnetization is treated as uniform and fixed. The magnet calculation does not yet solve self-demagnetization, nonlinear recoil curves, hysteresis, eddy currents, temperature effects, manufacturing variation or domain dynamics. Surface integration uses a finite quadrature grid and a small-distance regularization, so near-contact forces are approximate. Steel attraction uses an effective susceptibility/saturation model. The soft-body system uses a small tetrahedral lattice and simplified contacts.

Use SI units in the scene: metres, kilograms, seconds, newtons, tesla, amperes per metre and coulombs. The optional body-damping setting is a simplified numerical damping coefficient, not a fluid-dynamics calculation of aerodynamic drag.

## Controls

- Orbit: left mouse drag
- Pan: right mouse drag
- Zoom: mouse wheel
- Select and reposition: click and drag a body
- Use the toolbar to play, pause, step or reset
- Select an object to inspect its physical properties and switch between fixed and dynamic motion
- Adjust a magnet's remanence and heading in the inspector
- Enable magnetic field lines to inspect the calculated field direction

Dragging is a direct repositioning tool: it temporarily sets an object's pose and clears its velocity. It is not a force-based grab or joint.

## Reference implementations and literature

The project structure and interaction patterns were informed by these public projects:

- [Techbrology/AI-vtuber](https://github.com/Techbrology/AI-vtuber), for browser-hosted 3D visualization and simulation architecture.
- [Techbrology/wirecrash](https://github.com/Techbrology/wirecrash), for fixed-substep simulation, node-and-beam structures, deformation and collision-focused interaction.

The physical models are based on established references:

- [Magpylib: Physics and Computation](https://magpylib.readthedocs.io/en/stable/_pages/user_guide/guide_resources_01_physics.html), including magnetic scalar potential and bound magnetic surface charges.
- [Schomburg et al., Equations for the approximate calculation of forces between cuboid magnets](https://doi.org/10.1016/j.jmmm.2020.166694).
- [Rapier integration parameters](https://rapier.rs/javascript3d/classes/IntegrationParameters.html), including the fixed timestep and solver iteration controls.
- [Rubeck et al., Analytical Calculation of Magnet Systems: Magnetic Field Created by Charged Triangles and Polyhedra](https://doi.org/10.1109/TMAG.2012.2219511).
- [Macklin, Müller and Chentanez, XPBD: Position-Based Simulation of Compliant Constrained Dynamics](https://mmacklin.com/xpbd.pdf).
- [Rapier JavaScript documentation](https://rapier.rs/docs/user_guides/javascript/rigid_bodies/).

## Dependencies

- [Three.js](https://threejs.org/) (MIT)
- [Rapier 3D](https://github.com/dimforge/rapier) (Apache-2.0)

## Status

Early, working foundation. The rigid-body, magnetostatic and XPBD systems are deliberately separated so more materials, geometries and solvers can be added without turning the application into one monolithic physics loop.
