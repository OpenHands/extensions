export function Card(props: { title: string }) {
  return <h2 data-props={Object.keys(props).join(",")}>{props.title}</h2>;
}
