const roomKey=/^review-rooms\/([\w-]{1,80})\.json$/;

export function projectReviewRoom(db,key,room){
 if(!roomKey.test(key)||!room?.id||!room.owner)return;
 const remove=db.prepare('DELETE FROM review_directory WHERE room_id=?');
 const insert=db.prepare('INSERT OR IGNORE INTO review_directory VALUES(?,?,?,?,?,?,?)');
 const eraseInvites=db.prepare('DELETE FROM review_invite_directory WHERE room_id=?');
 const inviteRow=db.prepare('INSERT INTO review_invite_directory VALUES(?,?,?,?,?)');
 remove.run(room.id);eraseInvites.run(room.id);
 const kind=room.kind==='final'?'final':'concept',visible=Number(!room.trashedAt);
 const add=(user,role)=>insert.run(user,room.id,room.createdAt||'',kind,role,visible,room.title||'');
 add(room.owner,'owner');
 for(const member of room.members||[])if(member.user!==room.owner)add(member.user,'member');
 if(kind!=='final'||!visible)return;
 for(const invite of room.invites||[]){
   if(!invite.targetUser||invite.revoked||room.members?.some(m=>m.user===invite.targetUser&&m.inviteId===invite.id))continue;
   inviteRow.run(invite.targetUser,room.id,invite.id,invite.expiresAt,invite.inviterName||'作品作者');
 }
}

export function rebuildReviewDirectory(db){
 db.exec(`
 CREATE TABLE IF NOT EXISTS review_directory(
   user_id TEXT, room_id TEXT, created_at TEXT, kind TEXT, relationship TEXT, visible INTEGER, title TEXT,
   PRIMARY KEY(user_id,room_id)
 );
 CREATE INDEX IF NOT EXISTS review_directory_order ON review_directory(user_id,kind,created_at DESC,room_id DESC);
 CREATE INDEX IF NOT EXISTS review_directory_rooms ON review_directory(room_id);
 CREATE TABLE IF NOT EXISTS review_invite_directory(
   user_id TEXT, room_id TEXT, invite_id TEXT, expires_at TEXT, inviter_name TEXT,
   PRIMARY KEY(user_id,room_id,invite_id)
 );
 CREATE INDEX IF NOT EXISTS review_invite_directory_rooms ON review_invite_directory(room_id);
 `);
 db.exec('BEGIN IMMEDIATE');
 try{
   db.exec('DELETE FROM review_directory; DELETE FROM review_invite_directory');
   const records=db.prepare("SELECT key,data FROM objects WHERE key GLOB 'review-rooms/*.json' AND instr(substr(key,14),'/')=0");
   for(const {key,data} of records.iterate())projectReviewRoom(db,key,JSON.parse(Buffer.from(data).toString('utf8')));
   db.exec('COMMIT');
 }catch(error){db.exec('ROLLBACK');throw error}
}

export function updateReviewDirectory(db,key,data){
 if(roomKey.test(key))projectReviewRoom(db,key,JSON.parse(data.toString('utf8')));
}

export function readReviewDirectory(db,user,{after,kind,view,query,limit}){
 return db.prepare(`SELECT room_id AS id,created_at AS createdAt
   FROM review_directory WHERE user_id=?
   AND (?='' OR kind=?)
   AND (?='all' OR (relationship='owner' AND visible=1 AND ?='mine')
                OR (relationship='member' AND visible=1 AND ?='received')
                OR (relationship='owner' AND visible=0 AND ?='trash'))
   AND instr(lower(title),lower(?))>0
   AND (?='' OR (created_at,room_id)<(?,?))
   ORDER BY created_at DESC,room_id DESC LIMIT ?`)
   .all(user,kind,kind,view,view,view,view,query,after?.id||'',after?.createdAt||'',after?.id||'',limit);
}

export function readPendingReviewInvites(db,user){
 return db.prepare(`SELECT room_id AS roomId, invite_id AS inviteId, expires_at AS expiresAt, inviter_name AS inviter
   FROM review_invite_directory WHERE user_id=? AND expires_at>? ORDER BY expires_at,invite_id LIMIT 100`)
   .all(user,new Date().toISOString());
}
