import {readFileSync,writeFileSync} from 'node:fs';import{createHash}from'node:crypto';import assert from'node:assert/strict';
const w='/Users/hacker/.local/share/dafeiyu-companion/native-bubbles';const b=JSON.parse(readFileSync(w+'/baseline.json'));const hash=p=>createHash('sha256').update(readFileSync(p)).digest('hex');const old=readFileSync(w+'/backup/PetController.swift','utf8'),now=readFileSync(b.paths.source,'utf8');
function section(s,start,end){const a=s.indexOf(start),z=s.indexOf(end,a);assert.ok(a>=0&&z>a,'verified source anchors exist');return s.slice(a,z)}
assert.ok(section(now,'    static func isClaudeNotification','    // MARK:')===section(old,'    static func isClaudeNotification','    // MARK:'),'notification code byte-for-byte unchanged');
assert.ok(section(now,'    private func say(','    @objc private func playAction(')===section(old,'    private func say(','    @objc private func playAction('),'SAY code byte-for-byte unchanged');
assert.equal(hash(b.paths.notifier),b.hashes.notifier,'Claude notification app unchanged');
assert.equal(hash(b.paths.companion),b.hashes.companion,'persona and settings unchanged');assert.equal(hash(b.paths.config),b.hashes.config,'main settings unchanged');
assert.equal(hash(w+'/backup/dafeiyu-helper.app/Contents/Info.plist'),hash(w+'/build/dafeiyu-helper.app/Contents/Info.plist'),'bundle metadata unchanged');
const sourceHash=hash(b.paths.source),binaryHash=hash(w+'/build/dafeiyu-helper.app/Contents/MacOS/dafeiyu-helper');
if(process.argv.includes('--installed')) assert.equal(hash(b.paths.helper),binaryHash,'installed helper is tested stage');
else assert.equal(hash(b.paths.helper),b.hashes.helper,'live helper not externally replaced');
const result={checkedAt:new Date().toISOString(),sourceHash,binaryHash,notificationCodeUnchanged:true,sayCodeUnchanged:true,configurationUnchanged:true};
writeFileSync(w+(process.argv.includes('--installed')?'/installed.json':'/preinstall.json'),JSON.stringify(result,null,2)+'\n');console.log('Integrity checks passed.');
