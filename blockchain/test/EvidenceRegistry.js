const { expect } = require('chai');
const { ethers } = require('hardhat');

describe('EvidenceRegistry', function () {
  let registry, registrar;
  const hash = ethers.sha256(ethers.toUtf8Bytes('synthetic evidence'));

  beforeEach(async function () {
    [, registrar] = await ethers.getSigners();
    registry = await ethers.deployContract('EvidenceRegistry');
    await registry.waitForDeployment();
  });

  it('persists the original proof and distinguishes a changed file', async function () {
    await expect(registry.registerEvidence('case1', hash)).to.emit(registry, 'EvidenceRegistered');
    expect(await registry.isRegistered('case1')).to.equal(true);
    const proof = await registry.getProof('case1');
    expect(proof.sha256Hash).to.equal(hash);
    expect(proof.timestamp).to.be.greaterThan(0);
    expect((await registry.verifyEvidence.staticCall('case1', hash))[0]).to.equal(true);
    expect((await registry.verifyEvidence.staticCall('case1', ethers.id('changed')))[0]).to.equal(false);
    await expect(registry.registerEvidence('case1', hash)).to.be.reverted;
  });

  it('supports registrar delegation and revocation', async function () {
    const delegated = registry.connect(registrar);
    await expect(delegated.registerEvidence('a', hash)).to.be.reverted;
    await registry.addAuthorizedRegistrar(registrar.address);
    await delegated.registerEvidence('a', hash);
    expect((await registry.getProof('a')).registeredBy).to.equal(registrar.address);
    await registry.removeAuthorizedRegistrar(registrar.address);
    await expect(delegated.registerEvidence('b', hash)).to.be.reverted;
  });

  it('rejects missing identifiers and hashes', async function () {
    await expect(registry.registerEvidence('', hash)).to.be.reverted;
    await expect(registry.registerEvidence('b', ethers.ZeroHash)).to.be.reverted;
  });
});
