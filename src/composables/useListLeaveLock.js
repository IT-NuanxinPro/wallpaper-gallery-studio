const LEAVE_LOCK_PROPERTIES = ['position', 'left', 'top', 'right', 'width', 'height']

export function useListLeaveLock() {
  const previousStyles = new WeakMap()

  function lockLeavingItem(element) {
    if (!element?.style) return
    previousStyles.set(
      element,
      Object.fromEntries(LEAVE_LOCK_PROPERTIES.map(name => [name, element.style[name]]))
    )
    Object.assign(element.style, {
      position: 'absolute',
      left: `${element.offsetLeft}px`,
      top: `${element.offsetTop}px`,
      width: `${element.offsetWidth}px`,
      height: `${element.offsetHeight}px`,
      right: 'auto'
    })
  }

  function releaseLeavingItem(element) {
    const previous = previousStyles.get(element)
    if (!previous) return
    Object.assign(element.style, previous)
    previousStyles.delete(element)
  }

  return {
    lockLeavingItem,
    releaseLeavingItem
  }
}
