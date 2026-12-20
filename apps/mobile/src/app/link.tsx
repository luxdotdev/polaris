import { LinkScreen } from "../link/LinkScreen.tsx";
import { useNavigation } from "../navigation/navigation.ts";

const Link = () => {
  const { back } = useNavigation();

  return <LinkScreen onLinked={back} onCancel={back} />;
};

export default Link;
