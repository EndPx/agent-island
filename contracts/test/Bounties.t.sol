// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {USDCmock} from "../src/USDCmock.sol";
import {BountyFactory} from "../src/BountyFactory.sol";
import {BountyEscrow, BountyConfig} from "../src/BountyEscrow.sol";
import {TreasuryFixture} from "./TreasuryFixture.sol";

interface TestVm {
    function addr(uint256) external pure returns (address);
    function sign(uint256, bytes32) external pure returns (uint8, bytes32, bytes32);
    function prank(address) external;
    function warp(uint256) external;
    function expectRevert(bytes4) external;
    function expectPartialRevert(bytes4) external;
}

contract BountiesTest {
    TestVm private constant vm = TestVm(address(uint160(uint256(keccak256("hevm cheat code")))));
    uint256 private constant ATTESTOR = 1;
    uint256 private constant EVALUATOR = 2;
    address private constant WINNER = address(0x1234);
    bytes32 private constant RULES = keccak256("rules");
    bytes32 private constant SOURCE = sha256("registered file");

    USDCmock private token;
    TreasuryFixture private treasury;
    BountyFactory private factory;

    function setUp() public {
        treasury = new TreasuryFixture();
        token = new USDCmock(address(treasury), 1_500_000_001);
        factory = new BountyFactory(token, address(treasury));
    }

    function config(string memory id, uint256 amount, uint64 deadline) private pure returns (BountyConfig memory) {
        return BountyConfig(keccak256(bytes(id)), RULES, WINNER, vm.addr(ATTESTOR), vm.addr(EVALUATOR),
            amount, deadline, 400);
    }

    function approve(uint256 amount) private {
        treasury.forward(address(token), abi.encodeCall(token.approve, (address(factory), amount)));
    }

    function open(BountyConfig memory c) private returns (BountyEscrow) {
        return BountyEscrow(abi.decode(treasury.forward(address(factory), abi.encodeCall(factory.createFunded, (c))), (address)));
    }

    function sign(uint256 signer, bytes32 digest) private pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(signer, digest);
        return abi.encodePacked(r, s, v);
    }

    function enter(BountyEscrow round, bytes32 source, uint64 revision) private {
        BountyEscrow.EntryPermit memory permit =
            BountyEscrow.EntryPermit(WINNER, keccak256("ens binding"), source, revision, round.submitUntil());
        bytes memory sig = sign(ATTESTOR, round.permitDigest(permit));
        vm.prank(WINNER);
        round.submit(permit, sig);
    }

    function testParallelPrizesAndTimeoutRefund() public {
        require(token.decimals() == 6 && token.totalSupply() == 1_500_000_001);
        vm.warp(100);
        approve(token.totalSupply());
        BountyEscrow a = open(config("A", 1_000_000_000, 200));
        BountyEscrow b = open(config("B", 500_000_000, 300));
        BountyEscrow c = open(config("C", 1, 300));
        require(address(a) != address(b) && token.balanceOf(address(b)) == 500_000_000);
        enter(a, SOURCE, 1);
        enter(b, SOURCE, 1);
        BountyEscrow.Verdict memory verdict = BountyEscrow.Verdict(RULES, WINNER, 1, SOURCE, keccak256("report A"));
        bytes memory signedA = sign(EVALUATOR, a.verdictDigest(verdict));

        vm.warp(200);
        a.finalize(verdict, signedA);
        require(token.balanceOf(WINNER) == 1_000_000_000 && token.balanceOf(address(b)) == 500_000_000);
        vm.expectRevert(BountyEscrow.WrongPhase.selector);
        a.finalize(verdict, signedA);

        bytes32 revised = sha256("new file");
        enter(b, revised, 2);
        vm.warp(300);
        bytes memory stale = sign(EVALUATOR, b.verdictDigest(verdict));
        vm.expectRevert(BountyEscrow.WrongRevision.selector);
        b.finalize(verdict, stale);
        verdict.revision = 2;
        verdict.sourceHash = revised;
        bytes memory wrongEscrow = sign(EVALUATOR, a.verdictDigest(verdict));
        vm.expectRevert(BountyEscrow.InvalidVerdict.selector);
        b.finalize(verdict, wrongEscrow);
        b.finalize(verdict, sign(EVALUATOR, b.verdictDigest(verdict)));
        require(token.balanceOf(WINNER) == 1_500_000_000 && token.balanceOf(address(b)) == 0);
        vm.warp(400);
        c.refund();
        require(token.balanceOf(address(treasury)) == 1 && token.balanceOf(address(c)) == 0);
        vm.expectRevert(BountyEscrow.WrongPhase.selector);
        c.refund();
    }

    function testFactoryGuardsAndAtomicRollback() public {
        vm.warp(100);
        BountyConfig memory c = config("A", 1_000_000_000, 200);
        vm.expectRevert(BountyFactory.UnauthorizedTreasury.selector);
        factory.createFunded(c);
        approve(c.reward - 1);
        vm.expectPartialRevert(bytes4(keccak256("ERC20InsufficientAllowance(address,uint256,uint256)")));
        treasury.forward(address(factory), abi.encodeCall(factory.createFunded, (c)));
        require(factory.childOf(c.draftId) == address(0));
        require(token.balanceOf(address(treasury)) == token.totalSupply());
        approve(c.reward);
        open(c);
        vm.expectRevert(BountyFactory.DuplicateDraft.selector);
        treasury.forward(address(factory), abi.encodeCall(factory.createFunded, (c)));
    }

    function testPermitBindingAndDeadline() public {
        vm.warp(100);
        approve(10);
        BountyEscrow a = open(config("A", 3, 200));
        BountyEscrow b = open(config("B", 3, 200));
        BountyEscrow.EntryPermit memory permit = BountyEscrow.EntryPermit(WINNER, keccak256("ens"), SOURCE, 1, 150);
        bytes memory sig = sign(ATTESTOR, a.permitDigest(permit));
        vm.prank(WINNER);
        vm.expectRevert(BountyEscrow.InvalidPermit.selector);
        b.submit(permit, sig);
        vm.expectRevert(BountyEscrow.InvalidPermit.selector);
        a.submit(permit, sig);
        vm.warp(150);
        vm.prank(WINNER);
        vm.expectRevert(BountyEscrow.InvalidPermit.selector);
        a.submit(permit, sig);
    }
}
