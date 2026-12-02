const idPattern = /^[a-zA-Z0-9-]{1,80}$/;

export function classroomReview(roomId, versionId, classroom, task) {
  return '#/final/'+[roomId,versionId,classroom,task].map(encodeURIComponent).join('/');
}

export function reviewEndpoint(roomId) {
  const parts = globalThis.location?.hash.split('/') || [];
  if (parts[1] === 'final' && parts[2] === roomId && idPattern.test(parts[4] || '') && idPattern.test(parts[5] || '')) {
    return '/api/classrooms/'+parts[4]+'/reviews/'+parts[5]+'/'+roomId;
  }
  return '/api/review-rooms/'+roomId;
}
