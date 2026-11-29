Here are some key design decisions for the community:

- Who can participate? Who should participate?
- How do we store instructions and how do we let agents safely and productively participate and verify? Is there some sort of mathematical guarantee?
- What we should track?
- What should raise alerts? Can participants create new alerts?
- Signals?

Some ideas

1. Instructions for agents to help users set up scheduled tasks
2. Instructions for agents to participate
3. Blogs
4. Self-reporting systems for frontier AI models themselves?
5. Self-reporting systems for frontier AI labs?
6. VCAD Verified Compute Allocation Disclosures
7. Tracking data centers
8. Data Sources (public + private submissions)
   1. satellite images
   2. public benchmarks
9. We can potentially build the system to be a general purpose data collection + data visualization platform so that people can submit data or the platform can subscribe to data streams + agents can build visualization tools on there. We'll have monitoring setup to approve data / apps? Open intelligence system for tracking frontier AI development?
10. Append-only log (Merkle tree)
11. Privacy-Preserving Whistleblowing: ZK-Email / Semaphore proofs let an insider prove “I hold a DKIM-signed email from @lab.com” without revealing who they are.
12. Labs should be able to self-report as well
13. The main tradeoff in this platform is how strict we want the core schemas to be: imagine a spectrum from relational database to just raw object storage. We can have a verifiable core + extensible edge

Actually, I think the biggest problem right now is that I just want to build a platform, but I actually don't know exactly what to show the visistors. This means that I'm treating frontierwatch as a engineering project instead of something to actually provide value to the community. Instead, I should focus on figure out what is most important + valuable to show visitors first. If I wanted to build, just go work on [foundry]
