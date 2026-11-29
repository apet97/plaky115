----------------------- MODULE InstallerReplacement -----------------------
EXTENDS Naturals
CONSTANTS Platforms, PowerShellVersions
VARIABLES initial, platform, version, active, tx, cleanupSafe
vars == <<initial, platform, version, active, tx, cleanupSafe>>
BoundedPowerShellVersions == {<<5,1>>, <<7,0>>, <<7,1>>, <<7,2>>, <<8,0>>}
Installers == {"B","C"}
Binaries == {"A","B","C"}
Fresh == [phase |-> "init", stage |-> "none", backup |-> "none",
          verifiedBackup |-> FALSE, originalHash |-> "none", reported |-> "none"]
SupportedPowerShell(v) == v[1] > 7 \/ (v[1] = 7 /\ v[2] >= 2)
Init == /\ initial \in {"none","A"} /\ active = initial
        /\ platform \in Platforms
        /\ version \in (IF platform = "ps1" THEN PowerShellVersions ELSE {<<0,0>>})
        /\ tx = [i \in Installers |-> IF platform = "ps1" THEN [Fresh EXCEPT !.phase = "versionCheck"] ELSE Fresh]
        /\ cleanupSafe = TRUE
Update(i,t) == tx' = [tx EXCEPT ![i] = t]
Private(i,t) == Update(i,t) /\ UNCHANGED <<active,cleanupSafe>>
CheckVersion(i,t) ==
    /\ t.phase = "versionCheck"
    /\ Private(i,[t EXCEPT !.phase = IF SupportedPowerShell(version) THEN "init" ELSE "done"])
VerifyChecksum(i,t) ==
    /\ t.phase = "init"
    /\ \E p \in {"verified","cleanup"} : Private(i,[t EXCEPT !.phase = p])
StageBinary(i,t) ==
    /\ t.phase = "verified"
    /\ \E bytes \in {i,"corrupt"} : Private(i,[t EXCEPT !.stage = bytes, !.phase = "staged"])
ValidateStaged(i,t) ==
    /\ t.phase = "staged"
    /\ Private(i,[t EXCEPT !.phase = IF t.stage = i THEN "validated" ELSE "cleanup"])
TestPath(i,t) ==
    /\ t.phase = "validated"
    /\ Private(i,[t EXCEPT !.phase = CASE active = "none" -> "replace"
                                      [] platform = "ps1" -> "hashTarget" [] OTHER -> "copyBackup"])
HashTarget(i,t) ==
    /\ t.phase = "hashTarget"
    /\ Private(i,[t EXCEPT !.originalHash = active, !.phase = "copyBackup"])
CopyBackup(i,t) ==
    /\ t.phase = "copyBackup"
    /\ \/ \E bytes \in {active,"corrupt"} : Private(i,[t EXCEPT !.backup = bytes, !.phase = "cmp"])
       \/ \E partial \in {"none","corrupt"} : Private(i,[t EXCEPT !.backup = partial,
                     !.phase = IF platform = "ps1" THEN "cleanup" ELSE "discardBackup"])
CompareBackup(i,t) ==
    /\ t.phase = "cmp"
    /\ IF t.backup \in Binaries /\ t.backup = (IF platform = "ps1" THEN t.originalHash ELSE active)
       THEN Private(i,[t EXCEPT !.verifiedBackup = TRUE, !.phase = "backed_up"])
       ELSE Private(i,[t EXCEPT !.phase = "discardBackup"])
DiscardBackup(i,t) ==
    /\ t.phase = "discardBackup"
    /\ Private(i,[t EXCEPT !.backup = "none", !.phase = "cleanup"])
Promote(i,t) ==
    /\ t.phase \in {"replace","backed_up"}
    /\ platform = "sh" \/ t.phase = "backed_up" \/ active = "none"
    /\ active' = t.stage
    /\ Update(i,[t EXCEPT !.stage = "none", !.phase = "promoted"])
    /\ UNCHANGED cleanupSafe
FailReplace(i,t) ==
    /\ t.phase \in {"replace","backed_up"}
    /\ Private(i,[t EXCEPT !.phase = IF platform = "ps1" /\ t.verifiedBackup THEN "rehash" ELSE "cleanup",
                  !.reported = IF platform = "sh" /\ t.verifiedBackup THEN i ELSE "none"])
RecheckBackup(i,t) ==
    /\ t.phase = "rehash"
    /\ \/ Private(i,[t EXCEPT !.reported = IF t.backup \in Binaries /\ t.backup = t.originalHash THEN i ELSE "none",
                     !.phase = "cleanup"])
       \/ Private(i,[t EXCEPT !.phase = "cleanup"])
BackupDeleteFailed(i,t) ==
    /\ t.phase = "promoted" /\ t.verifiedBackup
    /\ Private(i,[t EXCEPT !.reported = IF platform = "sh" THEN i ELSE "none", !.phase = "cleanup"])
FinishReplace(i,t) ==
    /\ t.phase = "promoted"
    /\ Private(i,[t EXCEPT !.backup = "none", !.verifiedBackup = FALSE, !.phase = "cleanup"])
Interrupt(i,t) ==
    /\ t.phase \notin {"versionCheck","done","cleanup","interrupted"}
    /\ Private(i,[t EXCEPT !.phase = "interrupted"])
Cleanup(i,t) ==
    /\ t.phase \in {"interrupted","cleanup"}
    /\ active' = active
    /\ Update(i,[t EXCEPT !.stage = "none", !.phase = "done"])
    /\ cleanupSafe' = (active' = active /\ tx'[i].backup = t.backup /\
                        (\A j \in Installers \ {i} : tx'[j] = tx[j]))
Step(i) == LET t == tx[i] IN
    CheckVersion(i,t) \/ VerifyChecksum(i,t) \/ StageBinary(i,t) \/ ValidateStaged(i,t) \/ TestPath(i,t)
    \/ HashTarget(i,t) \/ CopyBackup(i,t) \/ CompareBackup(i,t) \/ DiscardBackup(i,t) \/ Promote(i,t)
    \/ FailReplace(i,t) \/ RecheckBackup(i,t) \/ BackupDeleteFailed(i,t)
    \/ FinishReplace(i,t) \/ Interrupt(i,t) \/ Cleanup(i,t)
Next == /\ UNCHANGED <<initial,platform,version>>
        /\ (\E i \in Installers : Step(i)) \/ ((\A i \in Installers : tx[i].phase = "done")
                                               /\ UNCHANGED <<tx,active,cleanupSafe>>)
UnsupportedPowerShellStops == platform = "ps1" /\ (version[1] < 7 \/ (version[1] = 7 /\ version[2] < 2)) =>
    active = initial /\ (\A i \in Installers : tx[i].phase \in {"versionCheck","done"} /\ tx[i].stage = "none" /\ tx[i].backup = "none")
OnlyVerifiedPublished == active \in Binaries \cup {"none"}
ExecutableAlwaysPresentOrRecoverable == initial = "A" => active \in Binaries
CleanupNeverDestroysActiveOrLastBackup == cleanupSafe
ReportedBackupExists == \A i \in Installers : tx[i].reported # "none" =>
    LET backup == tx[tx[i].reported] IN
        backup.verifiedBackup /\ backup.backup \in Binaries /\ (platform = "ps1" => backup.backup = tx[i].originalHash)
===========================================================================
