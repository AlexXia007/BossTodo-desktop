function compareTasks(a, b) {
  return Number(Boolean(b?.isPinned)) - Number(Boolean(a?.isPinned))
    || (a.sortOrder ?? 0) - (b.sortOrder ?? 0)
    || String(a.createdAt || '').localeCompare(String(b.createdAt || ''))
    || String(a.id).localeCompare(String(b.id))
}

function unitPinned(unit) {
  if (unit.kind === 'chain') return unit.members.some((item) => item.isPinned)
  return Boolean(unit.task?.isPinned)
}

function insertSorted(queue, task, taskById) {
  queue.push(task.id)
  queue.sort((leftId, rightId) => compareTasks(taskById.get(leftId), taskById.get(rightId)))
}

export function buildTaskChainLayout(tasks) {
  const activeTasks = tasks.filter((task) => !task.isDeleted && !task.isAbandoned)
  const taskById = new Map(activeTasks.map((task) => [task.id, task]))
  const predecessors = new Map()
  const successors = new Map(activeTasks.map((task) => [task.id, []]))

  for (const task of activeTasks) {
    const dependencies = [...new Set((task.dependencyIds || [])
      .filter((id) => id !== task.id && taskById.has(id)))]
    predecessors.set(task.id, dependencies)
    for (const dependencyId of dependencies) successors.get(dependencyId).push(task.id)
  }

  const metaById = new Map()
  const chains = new Map()
  const visited = new Set()

  for (const task of activeTasks) {
    if (visited.has(task.id)) continue
    const componentIds = []
    const queue = [task.id]
    visited.add(task.id)
    while (queue.length) {
      const currentId = queue.shift()
      componentIds.push(currentId)
      const neighbours = [...(predecessors.get(currentId) || []), ...(successors.get(currentId) || [])]
      for (const neighbourId of neighbours) {
        if (visited.has(neighbourId)) continue
        visited.add(neighbourId)
        queue.push(neighbourId)
      }
    }
    if (componentIds.length < 2) continue

    const componentSet = new Set(componentIds)
    const indegree = new Map(componentIds.map((id) => [id, (predecessors.get(id) || [])
      .filter((dependencyId) => componentSet.has(dependencyId)).length]))
    const ready = componentIds
      .filter((id) => indegree.get(id) === 0)
      .sort((leftId, rightId) => compareTasks(taskById.get(leftId), taskById.get(rightId)))
    const orderedIds = []
    while (ready.length) {
      const currentId = ready.shift()
      orderedIds.push(currentId)
      for (const successorId of successors.get(currentId) || []) {
        if (!componentSet.has(successorId)) continue
        indegree.set(successorId, indegree.get(successorId) - 1)
        if (indegree.get(successorId) === 0) insertSorted(ready, taskById.get(successorId), taskById)
      }
    }
    if (orderedIds.length !== componentIds.length) {
      const remaining = componentIds.filter((id) => !orderedIds.includes(id))
        .sort((leftId, rightId) => compareTasks(taskById.get(leftId), taskById.get(rightId)))
      orderedIds.push(...remaining)
    }

    const levels = new Map()
    const getLevel = (id, path = new Set()) => {
      if (levels.has(id)) return levels.get(id)
      if (path.has(id)) return 1
      const nextPath = new Set(path).add(id)
      const level = 1 + Math.max(0, ...(predecessors.get(id) || [])
        .filter((dependencyId) => componentSet.has(dependencyId))
        .map((dependencyId) => getLevel(dependencyId, nextPath)))
      levels.set(id, level)
      return level
    }
    componentIds.forEach((id) => getLevel(id))

    const hasBranch = componentIds.some((id) => {
      const predecessorCount = (predecessors.get(id) || []).filter((dependencyId) => componentSet.has(dependencyId)).length
      const successorCount = (successors.get(id) || []).filter((successorId) => componentSet.has(successorId)).length
      return predecessorCount > 1 || successorCount > 1
    })
    const linear = !hasBranch && orderedIds.length === componentIds.length

    const stableIds = [...componentIds].sort()
    const chainId = `chain:${stableIds.join('|')}`
    const firstId = orderedIds[0]
    const firstTask = taskById.get(firstId)
    const sameContext = componentIds.every((id) => {
      const item = taskById.get(id)
      return item.parentTaskId === firstTask.parentTaskId && item.listId === firstTask.listId
    })
    const chain = {
      id: chainId,
      orderedIds,
      total: componentIds.length,
      firstId,
      firstTitle: firstTask.title,
      parentTaskId: firstTask.parentTaskId || null,
      listId: firstTask.listId,
      sameContext,
      linear,
      label: '任务链'
    }
    chains.set(chainId, chain)

    orderedIds.forEach((id, index) => {
      const dependencyCount = (predecessors.get(id) || []).length
      metaById.set(id, {
        chainId,
        position: linear ? index + 1 : null,
        step: linear ? levels.get(id) : null,
        total: componentIds.length,
        dependencyCount,
        waiting: dependencyCount > 0,
        linear
      })
    })
  }

  return { metaById, chains }
}

export function buildLevelUnits(items, chains) {
  // TaskTree already ordered the items (pinned first, then the chosen sort). Keep that order
  // so 归类 / 排序 selections are what the board actually shows.
  const sortedItems = [...items]
  const positionById = new Map(sortedItems.map((item, index) => [item.id, index]))
  const byId = new Map(sortedItems.map((item) => [item.id, item]))
  const visibleByChain = new Map()

  for (const item of sortedItems) {
    const chainId = item.dependencyMeta?.chainId
    if (!chainId) continue
    if (!visibleByChain.has(chainId)) visibleByChain.set(chainId, [])
    visibleByChain.get(chainId).push(item)
  }

  const emittedChains = new Set()
  const units = []
  for (const item of sortedItems) {
    const chainId = item.dependencyMeta?.chainId
    const visibleMembers = chainId ? visibleByChain.get(chainId) || [] : []
    if (!chainId) {
      units.push({ kind: 'task', id: item.id, task: item, anchorOrder: positionById.get(item.id) ?? 0 })
      continue
    }
    const chain = chains.get(chainId)
    if (!chain?.linear) {
      units.push({ kind: 'task', id: item.id, task: item, anchorOrder: positionById.get(item.id) ?? 0 })
      continue
    }
    if (emittedChains.has(chainId)) continue
    emittedChains.add(chainId)
    const members = chain.orderedIds.map((id) => byId.get(id)).filter(Boolean)
    const memberPositions = new Map(chain.orderedIds.map((id, index) => [id, index + 1]))
    const anchor = byId.get(chain.firstId) || [...members].sort(compareTasks)[0]
    units.push({
      kind: 'chain',
      id: chainId,
      members,
      memberPositions,
      total: chain.total,
      firstTitle: chain.firstTitle,
      partial: members.length !== chain.total,
      sameContext: chain.sameContext,
      linear: chain.linear,
      label: chain.label,
      anchorOrder: anchor ? positionById.get(anchor.id) ?? 0 : 0
    })
  }

  return units.sort((a, b) => Number(unitPinned(b)) - Number(unitPinned(a)) || a.anchorOrder - b.anchorOrder || a.id.localeCompare(b.id))
}

export function flattenUnits(units) {
  return units.flatMap((unit) => unit.kind === 'chain'
    ? unit.members.map((task) => task.id)
    : [unit.task.id])
}
