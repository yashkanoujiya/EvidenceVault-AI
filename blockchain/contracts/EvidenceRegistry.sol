// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title EvidenceRegistry
 * @notice Stores SHA-256 hashes and timestamps for digital evidence integrity verification.
 * @dev Only hashes and timestamps are stored on-chain — no file content.
 */
contract EvidenceRegistry {
    struct IntegrityProof {
        bytes32 sha256Hash;
        uint256 timestamp;
        string evidenceId;
        address registeredBy;
    }

    /// @notice Contract owner who can manage authorized registrars
    address public owner;

    /// @notice Mapping of evidence ID to its integrity proof
    mapping(string => IntegrityProof) private proofs;

    /// @notice Tracks whether an evidence ID has been registered
    mapping(string => bool) private registered;

    /// @notice Addresses authorized to register evidence
    mapping(address => bool) public authorizedRegistrars;

    /// @notice Emitted when evidence is successfully registered
    event EvidenceRegistered(
        string indexed evidenceId,
        bytes32 sha256Hash,
        uint256 timestamp,
        address indexed registeredBy
    );

    /// @notice Emitted when evidence is verified against on-chain proof
    event EvidenceVerified(
        string indexed evidenceId,
        bool matched,
        uint256 timestamp,
        address indexed verifiedBy
    );

    modifier onlyOwner() {
        require(msg.sender == owner, "EvidenceRegistry: caller is not the owner");
        _;
    }

    modifier onlyAuthorized() {
        require(
            authorizedRegistrars[msg.sender] || msg.sender == owner,
            "EvidenceRegistry: caller is not authorized"
        );
        _;
    }

    constructor() {
        owner = msg.sender;
        authorizedRegistrars[msg.sender] = true;
    }

    /**
     * @notice Authorize an address to register evidence
     * @param registrar The address to authorize
     */
    function addAuthorizedRegistrar(address registrar) external onlyOwner {
        require(registrar != address(0), "EvidenceRegistry: zero address");
        authorizedRegistrars[registrar] = true;
    }

    /**
     * @notice Revoke registration authorization from an address
     * @param registrar The address to revoke
     */
    function removeAuthorizedRegistrar(address registrar) external onlyOwner {
        authorizedRegistrars[registrar] = false;
    }

    /**
     * @notice Register evidence hash on-chain. Rejects duplicate evidence IDs.
     * @param evidenceId Unique identifier for the evidence item
     * @param hash SHA-256 hash of the original evidence file
     */
    function registerEvidence(string calldata evidenceId, bytes32 hash) external onlyAuthorized {
        require(bytes(evidenceId).length > 0, "EvidenceRegistry: empty evidenceId");
        require(hash != bytes32(0), "EvidenceRegistry: empty hash");
        require(!registered[evidenceId], "EvidenceRegistry: evidence already registered");

        proofs[evidenceId] = IntegrityProof({
            sha256Hash: hash,
            timestamp: block.timestamp,
            evidenceId: evidenceId,
            registeredBy: msg.sender
        });

        registered[evidenceId] = true;

        emit EvidenceRegistered(evidenceId, hash, block.timestamp, msg.sender);
    }

    /**
     * @notice Verify evidence integrity by comparing current hash against stored proof
     * @param evidenceId The evidence identifier to verify
     * @param currentHash The current SHA-256 hash to compare against the stored hash
     * @return matched Whether the current hash matches the stored hash
     * @return timestamp The original registration timestamp (0 if not registered)
     */
    function verifyEvidence(
        string calldata evidenceId,
        bytes32 currentHash
    ) external returns (bool matched, uint256 timestamp) {
        require(registered[evidenceId], "EvidenceRegistry: evidence not registered");

        IntegrityProof storage proof = proofs[evidenceId];
        matched = (proof.sha256Hash == currentHash);
        timestamp = proof.timestamp;

        emit EvidenceVerified(evidenceId, matched, timestamp, msg.sender);

        return (matched, timestamp);
    }

    /**
     * @notice Retrieve the full integrity proof for a registered evidence item
     * @param evidenceId The evidence identifier to look up
     * @return The complete IntegrityProof struct
     */
    function getProof(string calldata evidenceId) external view returns (IntegrityProof memory) {
        require(registered[evidenceId], "EvidenceRegistry: evidence not registered");
        return proofs[evidenceId];
    }

    /**
     * @notice Check if an evidence ID has been registered
     * @param evidenceId The evidence identifier to check
     * @return Whether the evidence has been registered
     */
    function isRegistered(string calldata evidenceId) external view returns (bool) {
        return registered[evidenceId];
    }
}
