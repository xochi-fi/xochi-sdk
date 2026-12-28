-- Copyright (c) 2025-2026 Xochi Contributors
-- SPDX-License-Identifier: MIT
import Lean

/- Run from the repository root with Lean 4.19.0:
   lean --run proofs/quoteBounds/Retry.lean

   Model the integer selection in packages/client/src/quoteBounds.ts after
   validation, leg filtering and USD conversion. A missing cap is none.
   A converted cap of zero is some 0 and still participates in the minimum.
   Parsing, price conversion and the choice of source on ties are out of scope. -/
namespace QuoteBounds

def underBy (cap bps : Nat) := cap * (10000 - bps) / 10000

def candidate (unit usd : Option Nat) : Option Nat :=
  match unit, usd with
  | none, none => none
  | some u, none => some (underBy u 30)
  | none, some d => some (underBy d 100)
  | some u, some d => some (min (underBy u 30) (underBy d 100))

def retry (declined : Nat) (unit usd : Option Nat) : Option Nat :=
  (candidate unit usd).filter fun n => decide (0 < n ∧ n < declined)

theorem bounded (declined n : Nat) (unit usd : Option Nat)
    (h : retry declined unit usd = some n) :
    0 < n ∧ n < declined ∧
    (∀ u, unit = some u → n < u) ∧ (∀ d, usd = some d → n < d) := by
  cases unit <;> cases usd <;>
    simp [retry, candidate, Option.filter, underBy] at h ⊢ <;>
    omega

theorem roundedToZero (declined : Nat) (unit usd : Option Nat)
    (h : (∃ u, unit = some u ∧ underBy u 30 = 0) ∨
         (∃ d, usd = some d ∧ underBy d 100 = 0)) :
    retry declined unit usd = none := by
  cases unit <;> cases usd <;>
    simp [retry, candidate, Option.filter] at h ⊢ <;> omega

structure Vector where
  declined : Nat
  unit : Option Nat
  usd : Option Nat
  expected : Option Nat
  deriving Lean.FromJson

end QuoteBounds

open QuoteBounds

def main : IO Unit := do
  let json ← IO.ofExcept <| Lean.Json.parse (← IO.FS.readFile "proofs/quoteBounds/vectors.json")
  let vectors : Array Vector ← IO.ofExcept <| Lean.fromJson? json
  for v in vectors do
    let actual := retry v.declined v.unit v.usd
    unless actual == v.expected do
      throw <| IO.userError s!"retry {v.declined} {v.unit} {v.usd}: expected {v.expected}, got {actual}"
  IO.println s!"{vectors.size} retry vectors passed"
